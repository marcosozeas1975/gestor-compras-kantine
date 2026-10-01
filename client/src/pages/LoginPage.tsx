import React, { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getAppSettings } from '../lib/authService';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import {
  Lock,
  Mail,
  ShieldCheck,
  KeyRound,
  Eye,
  EyeOff,
  Sparkles,
  Building2,
  AlertCircle,
  HelpCircle,
  CheckCircle2
} from 'lucide-react';
import { useLocation } from 'wouter';

export default function LoginPage() {
  const { login, updatePassword, isAuthenticated, user } = useAuth();
  const [, setLocation] = useLocation();
  const settings = getAppSettings();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Troca de senha obrigatória no primeiro login
  const [needsNewPassword, setNeedsNewPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  // Redireciona se já estiver autenticado e sem pendência de troca
  React.useEffect(() => {
    if (isAuthenticated && user && !user.mustChangePassword) {
      if (user.role !== 'admin') {
        setLocation('/gerente');
      } else {
        setLocation('/');
      }
    } else if (isAuthenticated && user?.mustChangePassword) {
      setNeedsNewPassword(true);
    }
  }, [isAuthenticated, user, setLocation]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      toast.error('Preencha e-mail e senha.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await login(email, password);
      if (!res.success) {
        toast.error(res.error || 'Credenciais inválidas.');
        setIsSubmitting(false);
        return;
      }

      if (res.mustChangePassword) {
        setNeedsNewPassword(true);
        toast.warning('Primeiro acesso detectado. Por segurança, defina uma nova senha.');
      } else {
        toast.success('Login efetuado com sucesso!');
        setLocation(res.role !== 'admin' ? '/gerente' : '/');
      }
    } catch (err) {
      console.error(err);
      toast.error('Erro inesperado ao realizar login.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasswordChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      toast.error('A nova senha deve ter no mínimo 6 caracteres.');
      return;
    }
    if (newPassword === '123456') {
      toast.error('Escolha uma senha diferente da senha padrão inicial (123456).');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('A confirmação da senha não confere.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await updatePassword(newPassword);
      if (!res.success) {
        toast.error(res.error || 'Erro ao atualizar senha.');
        setIsSubmitting(false);
        return;
      }

      toast.success('Senha atualizada com sucesso! Acesso liberado.');
      setNeedsNewPassword(false);
      setLocation(user?.role !== 'admin' ? '/gerente' : '/');
    } catch (err) {
      console.error(err);
      toast.error('Falha ao atualizar senha.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-slate-950 flex flex-col justify-center items-center px-4 py-12 relative overflow-hidden">
      {/* Detalhes de fundo elegantes */}
      <div className="absolute -top-32 -left-32 w-96 h-96 bg-blue-600/20 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-emerald-600/15 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md relative z-10 space-y-6">
        {/* Identidade Visual / Cabeçalho */}
        <div className="text-center space-y-3">
          <div className={`inline-flex items-center justify-center p-3.5 rounded-2xl shadow-xl shadow-blue-900/30 ring-1 ring-white/20 overflow-hidden ${settings.logoUrl ? 'bg-white' : 'bg-gradient-to-tr from-blue-600 to-indigo-600 text-white'}`}>
            {settings.logoUrl ? (
              <img src={settings.logoUrl} alt="Logo" className="w-8 h-8 object-contain rounded-lg scale-150" />
            ) : (
              <Building2 className="w-8 h-8" />
            )}
          </div>

          <div>
            <h1 className="text-2xl font-extrabold text-white tracking-tight">
              {settings.appName || 'Gestor de Compras Kantine'}
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              Plataforma integrada de compras, fornecedores e demandas
            </p>
          </div>
        </div>

        {/* Card Principal: Login ou Troca Obrigatória */}
        <Card className="border-slate-800 bg-slate-900/90 text-slate-100 shadow-2xl backdrop-blur-md">
          {!needsNewPassword ? (
            <form onSubmit={handleLoginSubmit}>
              <CardHeader className="space-y-1.5 pb-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-lg font-bold text-white flex items-center gap-2">
                    <Lock className="w-4 h-4 text-blue-400" />
                    <span>Acesso ao Sistema</span>
                  </CardTitle>
                  <Badge variant="outline" className="border-blue-500/30 text-blue-400 text-[11px] bg-blue-500/10">
                    Área Segura
                  </Badge>
                </div>
                <CardDescription className="text-slate-400 text-xs">
                  Informe suas credenciais para gerenciar cotações e pedidos.
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-slate-400" />
                    <span>E-mail</span>
                  </label>
                  <Input
                    type="email"
                    placeholder="seu.email@empresa.com.br"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className="bg-slate-950/70 border-slate-700 text-white placeholder:text-slate-500 focus-visible:ring-blue-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-slate-400" />
                      <span>Senha</span>
                    </label>
                    <span className="text-[11px] text-slate-400">Padrão inicial: 123456</span>
                  </div>
                  <div className="relative">
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      className="bg-slate-950/70 border-slate-700 text-white placeholder:text-slate-500 pr-10 focus-visible:ring-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-200 transition-colors"
                      tabIndex={-1}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="p-3 bg-blue-950/40 border border-blue-800/40 rounded-lg text-[11px] text-blue-300 flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 shrink-0 text-blue-400 mt-0.5" />
                  <p>
                    O usuário administrador inicial é <strong>contato@mogsis.com.br</strong> com senha provisória <strong>123456</strong>.
                  </p>
                </div>
              </CardContent>

              <CardFooter className="flex flex-col gap-3 pt-2">
                <Button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold py-2.5 shadow-lg shadow-blue-600/30 transition-all"
                >
                  {isSubmitting ? 'Autenticando...' : 'Entrar no Sistema'}
                </Button>

                <div className="text-center text-[11px] text-slate-400">
                  Esqueceu sua senha? Solicite ao administrador o reset para a senha padrão.
                </div>
              </CardFooter>
            </form>
          ) : (
            /* Formulário Obrigatório de Troca de Senha no Primeiro Login */
            <form onSubmit={handlePasswordChangeSubmit}>
              <CardHeader className="space-y-1.5 pb-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-lg font-bold text-amber-400 flex items-center gap-2">
                    <AlertCircle className="w-5 h-5 text-amber-400" />
                    <span>Primeiro Acesso • Nova Senha</span>
                  </CardTitle>
                  <Badge variant="outline" className="border-amber-500/30 text-amber-300 text-[11px] bg-amber-500/10">
                    Obrigatório
                  </Badge>
                </div>
                <CardDescription className="text-slate-300 text-xs">
                  Por segurança corporativa, você deve alterar sua senha inicial antes de continuar.
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-300">Nova Senha</label>
                  <div className="relative">
                    <Input
                      type={showNewPassword ? 'text' : 'password'}
                      placeholder="Mínimo de 6 caracteres"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                      className="bg-slate-950/70 border-slate-700 text-white pr-10 focus-visible:ring-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword(!showNewPassword)}
                      className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-200 transition-colors"
                      tabIndex={-1}
                    >
                      {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-300">Confirmar Nova Senha</label>
                  <Input
                    type={showNewPassword ? 'text' : 'password'}
                    placeholder="Repita a nova senha"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    className="bg-slate-950/70 border-slate-700 text-white focus-visible:ring-amber-500"
                  />
                </div>

                <div className="p-3 bg-amber-950/30 border border-amber-800/40 rounded-lg text-xs text-amber-200/90 space-y-1">
                  <p className="font-semibold flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-amber-400" />
                    Regras de Segurança:
                  </p>
                  <ul className="list-disc list-inside text-[11px] text-slate-300 space-y-0.5">
                    <li>Mínimo de 6 caracteres</li>
                    <li>Deve ser diferente de 123456</li>
                    <li>Será solicitada em todos os seus próximos acessos</li>
                  </ul>
                </div>
              </CardContent>

              <CardFooter className="flex flex-col gap-2 pt-2">
                <Button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold py-2.5 shadow-lg shadow-amber-500/20 transition-all"
                >
                  {isSubmitting ? 'Salvando Senha...' : 'Salvar Nova Senha e Acessar'}
                </Button>
              </CardFooter>
            </form>
          )}
        </Card>

        {/* Rodapé Informativo */}
        <div className="text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <span>Gestor de Compras Kantine</span>
          <span>•</span>
          <span>Versão Corporativa 2.0</span>
        </div>
      </div>
    </div>
  );
}
