-- Gestor de Compras Kantine — segurança (aplicada em 2026-11-29 via Supabase)
-- Funções SECURITY DEFINER não devem ser chamáveis sem login.
revoke execute on function public.admin_mark_password_reset(uuid) from public, anon;
revoke execute on function public.complete_password_change() from public, anon;
revoke execute on function public.current_profile_role() from public, anon;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.is_manager_or_admin() from public, anon;
revoke execute on function public.list_active_buyers() from public, anon;
-- handle_new_user é função de gatilho: ninguém deve chamá-la pela API.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
-- Usuários logados continuam usando as funções do app e das políticas RLS.
grant execute on function public.admin_mark_password_reset(uuid) to authenticated;
grant execute on function public.complete_password_change() to authenticated;
grant execute on function public.current_profile_role() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_manager_or_admin() to authenticated;
grant execute on function public.list_active_buyers() to authenticated;
