import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type'
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

type Role = 'admin' | 'manager' | 'coordinator';
type Action = 'list' | 'create' | 'update' | 'reset_password' | 'delete';

const normalizeRole = (role: unknown): Role => role === 'admin' ? 'admin' : role === 'coordinator' ? 'coordinator' : 'manager';

function resolveDefaultKey(rawValue: string | undefined): string | undefined {
  if (!rawValue) return undefined;
  try {
    const parsed = JSON.parse(rawValue) as Record<string, unknown>;
    const defaultKey = parsed.default;
    if (typeof defaultKey === 'string' && defaultKey) return defaultKey;
    const firstKey = Object.values(parsed).find((value): value is string => typeof value === 'string' && Boolean(value));
    return firstKey;
  } catch {
    return rawValue;
  }
}

const toPublicUser = (row: Record<string, unknown>) => ({
  id: String(row.id),
  name: String(row.name || ''),
  email: String(row.email || '').toLowerCase(),
  role: normalizeRole(row.role),
  isActive: row.is_active !== false,
  mustChangePassword: row.must_change_password !== false,
  createdAt: String(row.created_at || new Date().toISOString()),
  updatedAt: String(row.updated_at || new Date().toISOString()),
  lastLoginAt: row.last_login_at ? String(row.last_login_at) : undefined
});

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || resolveDefaultKey(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'));
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || resolveDefaultKey(Deno.env.get('SUPABASE_SECRET_KEYS'));
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: 'A função não está configurada com as chaves do Supabase.' }, 500);
  }

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'Sessão não informada.' }, 401);
  const accessToken = authorization.slice('Bearer '.length);

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
  if (authError || !authData.user) return json({ error: 'Sessão inválida ou expirada.' }, 401);

  const { data: operator, error: operatorError } = await adminClient
    .from('users')
    .select('id, role, is_active')
    .eq('id', authData.user.id)
    .maybeSingle();
  if (operatorError || !operator || operator.role !== 'admin' || operator.is_active !== true) {
    return json({ error: 'Apenas administradores ativos podem administrar usuários.' }, 403);
  }

  let payload: { action?: Action; userId?: string; name?: string; email?: string; role?: Role; isActive?: boolean };
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Corpo JSON inválido.' }, 400);
  }

  const action = payload.action;
  if (!action) return json({ error: 'Informe a operação administrativa.' }, 400);

  try {
    if (action === 'list') {
      const { data, error } = await adminClient.from('users').select('*').order('created_at', { ascending: true });
      if (error) throw error;
      return json({ users: (data || []).map((row) => toPublicUser(row as Record<string, unknown>)) });
    }

    if (action === 'create') {
      const name = String(payload.name || '').trim();
      const email = String(payload.email || '').trim().toLowerCase();
      const role = normalizeRole(payload.role);
      if (!name) return json({ error: 'Informe o nome do usuário.' }, 400);
      if (!email || !email.includes('@')) return json({ error: 'Informe um e-mail válido.' }, 400);

      const { data: created, error: createError } = await adminClient.auth.admin.createUser({
        email,
        password: '123456',
        email_confirm: true,
        user_metadata: { name },
        app_metadata: { role }
      });
      if (createError || !created.user) return json({ error: createError?.message || 'Não foi possível criar o usuário.' }, 400);

      const { data: saved, error: saveError } = await adminClient
        .from('users')
        .upsert({
          id: created.user.id,
          name,
          email,
          role,
          is_active: true,
          must_change_password: true
        })
        .select('*')
        .single();
      if (saveError) {
        await adminClient.auth.admin.deleteUser(created.user.id);
        throw saveError;
      }
      return json({ user: toPublicUser(saved as Record<string, unknown>) });
    }

    if (!payload.userId) return json({ error: 'Usuário alvo não informado.' }, 400);
    const userId = payload.userId;
    const { data: target, error: targetError } = await adminClient.from('users').select('*').eq('id', userId).maybeSingle();
    if (targetError || !target) return json({ error: 'Usuário não encontrado.' }, 404);
    const targetEmail = String(target.email || '').toLowerCase();

    if (action === 'reset_password') {
      const { error } = await adminClient.auth.admin.updateUserById(userId, { password: '123456' });
      if (error) throw error;
      const { data: updated, error: updateError } = await adminClient
        .from('users')
        .update({ must_change_password: true })
        .eq('id', userId)
        .select('*')
        .single();
      if (updateError) throw updateError;
      return json({ user: toPublicUser(updated as Record<string, unknown>) });
    }

    if (action === 'update') {
      if (targetEmail === 'contato@mogsis.com.br' && payload.isActive === false) {
        return json({ error: 'O administrador principal não pode ser inativado.' }, 400);
      }
      if (targetEmail === 'contato@mogsis.com.br' && payload.role !== undefined && normalizeRole(payload.role) !== 'admin') {
        return json({ error: 'O administrador principal não pode deixar de ser Administrador.' }, 400);
      }
      const patch: Record<string, unknown> = {};
      if (payload.name !== undefined) patch.name = String(payload.name).trim();
      if (payload.role !== undefined) patch.role = normalizeRole(payload.role);
      if (payload.isActive !== undefined) patch.is_active = Boolean(payload.isActive);
      const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(userId, {
        user_metadata: payload.name === undefined ? undefined : { name: String(payload.name).trim() },
        app_metadata: payload.role === undefined ? undefined : { role: normalizeRole(payload.role) }
      });
      if (authUpdateError) throw authUpdateError;
      const { data: updated, error: updateError } = await adminClient.from('users').update(patch).eq('id', userId).select('*').single();
      if (updateError) throw updateError;
      // Mantém o perfil legado coerente para instalações que ainda consultam
      // public.profiles durante a transição para public.users.
      if (Object.keys(patch).length > 0) {
        const { error: profileUpdateError } = await adminClient
          .from('profiles')
          .update(patch)
          .eq('id', userId);
        if (profileUpdateError) throw profileUpdateError;
      }
      return json({ user: toPublicUser(updated as Record<string, unknown>) });
    }

    if (action === 'delete') {
      if (targetEmail === 'contato@mogsis.com.br' || userId === authData.user.id) {
        return json({ error: 'O administrador principal ou a própria conta não pode ser excluído.' }, 400);
      }
      const { error } = await adminClient.auth.admin.deleteUser(userId);
      if (error) throw error;
      return json({ success: true });
    }

    return json({ error: 'Operação não reconhecida.' }, 400);
  } catch (error) {
    console.error('[admin-users]', error);
    return json({ error: error instanceof Error ? error.message : 'Erro interno ao administrar usuários.' }, 500);
  }
});
