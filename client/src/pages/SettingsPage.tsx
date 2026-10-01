import React, { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  getUsers,
  createUser,
  updateUser,
  deleteUser,
  resetUserPasswordToDefault,
  getAppSettings,
  saveAppSettings,
  INITIAL_DEFAULT_PASSWORD
} from '../lib/authService';
import { AppUser, UserRole, AppSettings } from '../types/auth';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { toast } from 'sonner';
import {
  Users,
  UserPlus,
  KeyRound,
  RotateCcw,
  Trash2,
  Shield,
  ShieldCheck,
  Check,
  X,
  Database,
  ArrowLeft,
  Settings as SettingsIcon,
  HelpCircle,
  Building2,
  Upload,
  RefreshCw,
  AlertTriangle,
  Pencil
} from 'lucide-react';
import { Link, useLocation } from 'wouter';
import {
  createSupabaseUser,
  deleteSupabaseUser,
  listSupabaseUsers,
  resetSupabaseUserPassword,
  updateSupabaseUser
} from '../lib/supabaseUserAdminService';

type ManagedUser = Omit<AppUser, 'passwordHash'>;

export default function SettingsPage() {
  const { user, isAdmin, isCloudAuth, logout, refreshSession } = useAuth();
  const [, setLocation] = useLocation();

  const [usersList, setUsersList] = useState<ManagedUser[]>([]);
  const [settings, setSettings] = useState<AppSettings>(() => getAppSettings());

  // Modal para Criar Novo Usuário
  const [isNewUserModalOpen, setIsNewUserModalOpen] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('manager');

  // Modal de Confirmação de Reset de Senha
  const [resetTargetUser, setResetTargetUser] = useState<ManagedUser | null>(null);

  // Modal de edição de usuário
  const [editTargetUser, setEditTargetUser] = useState<ManagedUser | null>(null);
  const [editUserName, setEditUserName] = useState('');
  const [editUserRole, setEditUserRole] = useState<UserRole>('manager');

  // Modal de Confirmação de Exclusão de Usuário
  const [deleteTargetUser, setDeleteTargetUser] = useState<ManagedUser | null>(null);

  // Campos de Configuração do Supabase
  const [supabaseUrl, setSupabaseUrl] = useState(settings.supabase.url);
  const [supabaseAnonKey, setSupabaseAnonKey] = useState(settings.supabase.anonKey);
  const [appName, setAppName] = useState(settings.appName);
  const [logoUrl, setLogoUrl] = useState(settings.logoUrl || '');

  const refreshUsersList = async () => {
    if (!isCloudAuth) {
      setUsersList(getUsers());
      return;
    }
    const result = await listSupabaseUsers();
    if (!result.success) {
      toast.error(result.error || 'Não foi possível carregar os usuários online.');
      return;
    }
    setUsersList(result.users || []);
  };

  useEffect(() => {
    if (!isAdmin) {
      toast.error('Apenas administradores podem acessar as configurações de usuários.');
      setLocation('/');
      return;
    }
    void refreshUsersList();
  }, [isAdmin, isCloudAuth, setLocation]);

  const handleCreateUserSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = isCloudAuth
      ? await createSupabaseUser({ name: newUserName, email: newUserEmail, role: newUserRole })
      : createUser({ name: newUserName, email: newUserEmail, role: newUserRole });

    if (!res.success) {
      toast.error(res.error || 'Erro ao cadastrar usuário.');
      return;
    }

    toast.success(`Usuário ${res.user?.name} cadastrado com sucesso! Senha inicial: 123456`);
    setIsNewUserModalOpen(false);
    setNewUserName('');
    setNewUserEmail('');
    setNewUserRole('manager');
    void refreshUsersList();
  };

  const handleConfirmResetPassword = async () => {
    if (!resetTargetUser) return;
    const res = isCloudAuth
      ? await resetSupabaseUserPassword(resetTargetUser.id)
      : await resetUserPasswordToDefault(resetTargetUser.id);
    if (!res.success) {
      toast.error(res.error || 'Erro ao resetar senha.');
      return;
    }

    toast.success(`Senha do usuário ${resetTargetUser.name} resetada para 123456. A troca será exigida no próximo login.`);
    setResetTargetUser(null);
    void refreshUsersList();
  };

  const handleOpenEditUser = (target: ManagedUser) => {
    setEditTargetUser(target);
    setEditUserName(target.name);
    setEditUserRole(target.role);
  };

  const handleSaveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTargetUser) return;
    const name = editUserName.trim();
    if (!name) {
      toast.error('Informe o nome do usuário.');
      return;
    }

    const res = isCloudAuth
      ? await updateSupabaseUser(editTargetUser.id, { name, role: editUserRole })
      : updateUser(editTargetUser.id, { name, role: editUserRole });
    if (!res.success) {
      toast.error(res.error || 'Não foi possível salvar as alterações do usuário.');
      return;
    }

    const roleLabel = editUserRole === 'coordinator' ? 'Coordenador' : editUserRole === 'manager' ? 'Gerente' : 'Administrador';
    toast.success(`Dados de ${name} atualizados. Perfil: ${roleLabel}.`);
    if (user?.id === editTargetUser.id) await refreshSession();
    setEditTargetUser(null);
    void refreshUsersList();
  };

  const handleConfirmDeleteUser = async () => {
    if (!deleteTargetUser) return;
    const res = isCloudAuth
      ? await deleteSupabaseUser(deleteTargetUser.id)
      : deleteUser(deleteTargetUser.id);
    if (!res.success) {
      toast.error(res.error || 'Erro ao remover usuário.');
      return;
    }

    toast.success(`Usuário ${deleteTargetUser.name} excluído com sucesso.`);
    setDeleteTargetUser(null);
    void refreshUsersList();
  };

  const handleToggleUserActive = async (target: ManagedUser) => {
    if (target.email.toLowerCase() === 'contato@mogsis.com.br') {
      toast.error('O administrador principal não pode ser inativado.');
      return;
    }

    const res = isCloudAuth
      ? await updateSupabaseUser(target.id, { isActive: !target.isActive })
      : updateUser(target.id, { isActive: !target.isActive });
    if (res.success) {
      toast.info(`Status do usuário atualizado para ${!target.isActive ? 'Ativo' : 'Inativo'}.`);
      void refreshUsersList();
    } else if (res.error) {
      toast.error(res.error);
    }
  };

  const handleSaveGeneralSettings = (e: React.FormEvent) => {
    e.preventDefault();
    const updated: AppSettings = {
      ...settings,
      appName: appName.trim() || 'Gestor de Compras Kantine',
      logoUrl: logoUrl.trim(),
      supabase: {
        ...settings.supabase,
        url: supabaseUrl.trim(),
        anonKey: supabaseAnonKey.trim(),
        isConnected: Boolean(supabaseUrl.trim() && supabaseAnonKey.trim())
      }
    };

    saveAppSettings(updated);
    setSettings(updated);
    toast.success('Configurações salvas com sucesso!');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Topo / Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20 shadow-xs">
        <div className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/">
              <Button variant="ghost" size="sm" className="h-9 gap-1.5 text-slate-600 hover:text-slate-900">
                <ArrowLeft className="w-4 h-4" />
                <span>Voltar ao Gestor</span>
              </Button>
            </Link>
            <div className="h-5 w-px bg-slate-200 hidden sm:block" />
            <div className="flex items-center gap-2">
              <div className="p-2 bg-slate-900 text-white rounded-xl shadow-xs">
                <SettingsIcon className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-base font-bold text-slate-900">Painel de Configurações & Usuários</h1>
                <p className="text-xs text-slate-500">Gestão de acessos, administradores e integração com banco online</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500 hidden md:inline">
              Logado como <strong>{user?.name}</strong> ({user?.email}) · <strong>{user?.role === 'coordinator' ? 'Coordenador' : user?.role === 'manager' ? 'Gerente' : 'Administrador'}</strong>
            </span>
            <Button
              onClick={logout}
              variant="outline"
              size="sm"
              className="text-xs text-rose-600 border-rose-200 hover:bg-rose-50"
            >
              Sair da Conta
            </Button>
          </div>
        </div>
      </header>

      {/* Conteúdo Principal */}
      <main className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 py-6 space-y-6 flex-1">
        {/* SEÇÃO 1: GESTÃO DE USUÁRIOS */}
        <Card className="border-slate-200 shadow-xs">
          <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-blue-600" />
                <CardTitle className="text-lg font-bold text-slate-900">Usuários & Permissões</CardTitle>
                <Badge variant="outline" className="text-xs font-semibold bg-blue-50 text-blue-700 border-blue-200">
                  {usersList.length} cadastrado(s)
                </Badge>
              </div>
              <CardDescription className="text-xs text-slate-500 mt-1">
                {isCloudAuth ? (
                  <>Usuários administrados online em <strong>public.users</strong>; autenticação e senha permanecem protegidas no Supabase Auth.</>
                ) : (
                  <>Modo local: controle quem acessa como <strong>Gerente</strong>, <strong>Coordenador</strong> ou <strong>Administrador</strong>.</>
                )}
              </CardDescription>
            </div>

            <Button
              onClick={() => setIsNewUserModalOpen(true)}
              className="bg-blue-600 hover:bg-blue-500 text-white gap-2 h-9 text-xs font-semibold shadow-xs"
            >
              <UserPlus className="w-4 h-4" />
              <span>Novo Usuário</span>
            </Button>
          </CardHeader>

          <CardContent className="p-0">
            <div className="max-h-[65vh] overflow-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-20">
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px] shadow-sm">
                    <th className="py-3 px-4">Nome</th>
                    <th className="py-3 px-4">E-mail</th>
                    <th className="py-3 px-4">Função / Perfil</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Troca de Senha</th>
                    <th className="py-3 px-4">Último Acesso</th>
                    <th className="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usersList.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {u.name}
                        {u.email.toLowerCase() === 'contato@mogsis.com.br' && (
                          <span className="ml-1.5 text-[10px] text-blue-600 font-bold bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                            Principal
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600 font-mono text-[11px]">{u.email}</td>
                      <td className="py-3 px-4">
                        {u.role === 'admin' ? (
                          <Badge className="bg-purple-100 text-purple-800 border-purple-200 hover:bg-purple-100 text-[11px] gap-1">
                            <ShieldCheck className="w-3 h-3 text-purple-600" />
                            Admin / Compras
                          </Badge>
                        ) : u.role === 'coordinator' ? (
                          <Badge className="bg-cyan-100 text-cyan-800 border-cyan-200 hover:bg-cyan-100 text-[11px] gap-1">
                            <Users className="w-3 h-3 text-cyan-600" />
                            Coordenador
                          </Badge>
                        ) : (
                          <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-100 text-[11px] gap-1">
                            <Shield className="w-3 h-3 text-emerald-600" />
                            Gerente
                          </Badge>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <button
                          onClick={() => handleToggleUserActive(u)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors ${
                            u.isActive
                              ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                              : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                          }`}
                          title="Clique para alternar o status do usuário"
                        >
                          {u.isActive ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              Ativo
                            </>
                          ) : (
                            <>
                              <X className="w-3 h-3 text-rose-600" />
                              Inativo
                            </>
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-4">
                        {u.mustChangePassword ? (
                          <Badge variant="outline" className="text-amber-700 bg-amber-50 border-amber-300 text-[10px]">
                            Pendente 1º Login
                          </Badge>
                        ) : (
                          <span className="text-slate-400 text-[11px]">Senha Definida</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-500 text-[11px]">
                        {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('pt-BR') : 'Nunca acessou'}
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                        <Button
                          onClick={() => handleOpenEditUser(u)}
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs text-blue-700 border-blue-300 hover:bg-blue-50 gap-1"
                          title="Editar nome e perfil do usuário"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Editar</span>
                        </Button>
                        <Button
                          onClick={() => setResetTargetUser(u)}
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs text-amber-700 border-amber-300 hover:bg-amber-50 gap-1"
                          title="Resetar senha para 123456"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Resetar Senha</span>
                        </Button>

                        {u.email.toLowerCase() !== 'contato@mogsis.com.br' && (
                          <Button
                            onClick={() => setDeleteTargetUser(u)}
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-rose-600 hover:bg-rose-50"
                            title="Remover usuário"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 text-xs text-slate-600 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Todo novo usuário ou usuário resetado recebe a senha inicial <strong>123456</strong> e é obrigado a criar uma nova senha no primeiro login.
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* SEÇÃO 2: IDENTIDADE VISUAL & LOGOTIPO */}
        <Card className="border-slate-200 shadow-xs">
          <CardHeader className="pb-4 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-indigo-600" />
              <CardTitle className="text-base font-bold text-slate-900">Identidade do Gestor Kantine</CardTitle>
            </div>
            <CardDescription className="text-xs text-slate-500">
              Personalize o nome da ferramenta e a URL do logotipo da empresa que substituirá o ícone de carrinho.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4">
            <form onSubmit={handleSaveGeneralSettings} className="space-y-4 max-w-2xl">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">Nome Oficial da Ferramenta</label>
                <Input
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  placeholder="Gestor de Compras Kantine"
                  className="bg-white"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  URL da Logo Oficial da Kantine
                </label>
                <Input
                  value={logoUrl}
                  onChange={(e) => setLogoUrl(e.target.value)}
                  placeholder="https://exemplo.com/logo-kantine.png"
                  className="bg-white"
                />
                <p className="text-[11px] text-slate-500">
                  Cole o link da logo ou envie o arquivo da imagem para que eu suba e configure para você.
                </p>
              </div>

              {logoUrl && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center gap-3">
                  <span className="text-xs font-semibold text-slate-600">Prévia da Logo:</span>
                  <img
                    src={logoUrl}
                    alt="Logo Kantine"
                    className="h-9 max-w-[160px] object-contain rounded bg-white p-1 border border-slate-200"
                    onError={(e) => {
                      (e.target as HTMLElement).style.display = 'none';
                    }}
                  />
                </div>
              )}

              <Button type="submit" className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold h-9">
                Salvar Identidade
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* SEÇÃO 3: PREPARAÇÃO PARA BANCO ONLINE (SUPABASE) */}
        <Card className="border-slate-200 shadow-xs">
          <CardHeader className="pb-4 border-b border-slate-100">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database className="w-5 h-5 text-emerald-600" />
                <CardTitle className="text-base font-bold text-slate-900">Conexão com Banco Online (Supabase)</CardTitle>
              </div>
              <Badge
                variant="outline"
                className={
                  settings.supabase.isConnected
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 text-xs'
                    : 'bg-amber-50 text-amber-700 border-amber-300 text-xs'
                }
              >
                {settings.supabase.isConnected ? 'Chaves Preenchidas' : 'Aguardando Credenciais'}
              </Badge>
            </div>
              <CardDescription className="text-xs text-slate-500">
                {isCloudAuth
                  ? <>Conexão ativa. A tabela pública <strong>users</strong> administra os perfis da ferramenta e o Supabase Auth protege as credenciais.</>
                  : <>Cole o <strong>Project URL</strong> e a <strong>Anon Public Key</strong> aqui para ativar o sincronismo online.</>}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4 max-w-2xl">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Project URL (Supabase)</label>
              <Input
                value={supabaseUrl}
                onChange={(e) => setSupabaseUrl(e.target.value)}
                placeholder="https://xyzcompany.supabase.co"
                className="bg-white font-mono text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Anon Public API Key (Supabase)</label>
              <Input
                type="password"
                value={supabaseAnonKey}
                onChange={(e) => setSupabaseAnonKey(e.target.value)}
                placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                className="bg-white font-mono text-xs"
              />
            </div>

            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 space-y-1">
                <p className="font-semibold flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  {isCloudAuth ? 'Gestão online ativa' : 'Pronto para a Migração'}
                </p>
                <p className="text-[11px] text-emerald-700">
                {isCloudAuth
                  ? 'Novos usuários, reset de senha, ativação e exclusão passam pela Edge Function administrativa, sem expor a service_role no navegador.'
                  : 'A ferramenta já está organizada para transferir todo o catálogo, fornecedores, cotações e compras para as tabelas online assim que você fornecer essas credenciais.'}
                </p>
            </div>

            <Button onClick={handleSaveGeneralSettings} className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold h-9">
              Salvar Configuração do Supabase
            </Button>
          </CardContent>
        </Card>
      </main>

      {/* MODAL: NOVO USUÁRIO */}
      <Dialog open={isNewUserModalOpen} onOpenChange={setIsNewUserModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-blue-600" />
              <span>Cadastrar Novo Usuário</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              O usuário nascerá com senha provisória <strong>123456</strong> e terá que trocá-la no primeiro acesso.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateUserSubmit} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Nome Completo</label>
              <Input
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                placeholder="Ex.: Mariana Silva"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">E-mail Corporativo</label>
              <Input
                type="email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                placeholder="mariana@kantine.com.br"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700">Perfil de Acesso</label>
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                className="w-full text-xs h-9 rounded-md border border-slate-300 bg-white px-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="manager">Gerente (Checklist Semanal & Compras)</option>
                <option value="coordinator">Coordenador (mesmos acessos do gerente)</option>
                <option value="admin">Administrador (Compras, Cotações, Configurações)</option>
              </select>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600">
              <p className="font-semibold text-slate-800">Senha Provisória:</p>
              <p className="text-slate-600 mt-0.5">
                Será definida como <code>123456</code>. O sistema exigirá uma nova senha segura no primeiro acesso do usuário.
              </p>
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" size="sm" onClick={() => setIsNewUserModalOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" size="sm" className="bg-blue-600 hover:bg-blue-500 text-white font-semibold">
                Cadastrar Usuário
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL: EDIÇÃO DE USUÁRIO */}
      <Dialog open={Boolean(editTargetUser)} onOpenChange={(open) => !open && setEditTargetUser(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-blue-700 flex items-center gap-2">
              <Pencil className="w-4 h-4 text-blue-600" />
              <span>Editar Usuário</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Atualize o nome e o perfil de acesso. A senha e o e-mail continuam protegidos pelo Supabase Auth.
            </DialogDescription>
          </DialogHeader>

          {editTargetUser && (
            <form onSubmit={handleSaveUserEdit} className="space-y-4 py-2">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">Nome Completo</label>
                <Input
                  value={editUserName}
                  onChange={(e) => setEditUserName(e.target.value)}
                  placeholder="Nome do usuário"
                  required
                  autoFocus
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">E-mail</label>
                <Input value={editTargetUser.email} readOnly disabled className="bg-slate-100 text-slate-500 font-mono text-xs" />
                <p className="text-[11px] text-slate-500">A alteração de e-mail exige confirmação no Supabase Auth e permanece fora desta edição rápida.</p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">Função / Perfil</label>
                <select
                  value={editUserRole}
                  onChange={(e) => setEditUserRole(e.target.value as UserRole)}
                  disabled={editTargetUser.email.toLowerCase() === 'contato@mogsis.com.br'}
                  className="w-full text-xs h-9 rounded-md border border-slate-300 bg-white px-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100 disabled:text-slate-500"
                >
                  <option value="manager">Gerente</option>
                  <option value="coordinator">Coordenador</option>
                  <option value="admin">Administrador</option>
                </select>
                {editTargetUser.email.toLowerCase() === 'contato@mogsis.com.br' && (
                  <p className="text-[11px] text-amber-700">O administrador principal permanece como Administrador.</p>
                )}
              </div>

              <DialogFooter className="gap-2 sm:gap-0">
                <Button type="button" variant="outline" size="sm" onClick={() => setEditTargetUser(null)}>
                  Cancelar
                </Button>
                <Button type="submit" size="sm" className="bg-blue-600 hover:bg-blue-500 text-white font-semibold">
                  Salvar Alterações
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* MODAL: RESET DE SENHA */}
      <Dialog open={Boolean(resetTargetUser)} onOpenChange={(open) => !open && setResetTargetUser(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-amber-700 flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-amber-600" />
              <span>Resetar Senha do Usuário</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Confirme para resetar a senha deste colaborador.
            </DialogDescription>
          </DialogHeader>

          {resetTargetUser && (
            <div className="space-y-3 py-2 text-xs text-slate-600">
              <p>
                A senha de <strong>{resetTargetUser.name}</strong> ({resetTargetUser.email}) será alterada para:
              </p>
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-center font-mono font-bold text-base text-amber-900">
                123456
              </div>
              <p className="text-slate-500">
                No próximo login, o usuário será imediatamente orientado a definir uma nova senha pessoal antes de acessar qualquer área do sistema.
              </p>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" size="sm" onClick={() => setResetTargetUser(null)}>
              Cancelar
            </Button>
            <Button
              onClick={handleConfirmResetPassword}
              size="sm"
              className="bg-amber-600 hover:bg-amber-500 text-white font-semibold"
            >
              Confirmar Reset
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODAL: EXCLUSÃO DE USUÁRIO */}
      <Dialog open={Boolean(deleteTargetUser)} onOpenChange={(open) => !open && setDeleteTargetUser(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-rose-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600" />
              <span>Excluir Usuário</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Esta ação revogará o acesso deste colaborador imediatamente.
            </DialogDescription>
          </DialogHeader>

          {deleteTargetUser && (
            <div className="space-y-2 py-2 text-xs text-slate-600">
              <p>
                Tem certeza que deseja excluir o usuário <strong>{deleteTargetUser.name}</strong> ({deleteTargetUser.email})?
              </p>
              <p className="text-slate-500">
                O histórico de compras e cotações realizadas continuará preservado no banco de dados.
              </p>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" size="sm" onClick={() => setDeleteTargetUser(null)}>
              Cancelar
            </Button>
            <Button
              onClick={handleConfirmDeleteUser}
              size="sm"
              className="bg-rose-600 hover:bg-rose-500 text-white font-semibold"
            >
              Sim, Excluir Usuário
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
