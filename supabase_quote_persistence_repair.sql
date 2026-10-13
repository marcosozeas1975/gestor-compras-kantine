-- ============================================================
-- Gestor de Compras Kantine — reparo de persistência de cotações
-- ============================================================
-- Execute no Supabase Dashboard > SQL Editor se o usuário que gera
-- cotações não for admin (manager/coordinator).
-- Idempotente: não apaga nem recria registros.
-- Requer public.users com as colunas id, role e is_active.

begin;

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'A tabela public.users não existe. Execute primeiro supabase_users_migration.sql.';
  end if;
  if to_regclass('public.quote_requests') is null
     or to_regclass('public.quote_request_items') is null then
    raise exception 'As tabelas de cotação não existem. Execute supabase_quote_flow_repair.sql primeiro.';
  end if;
end
$$;

create or replace function public.is_manager_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select u.is_active = true
       and u.role in ('admin', 'manager', 'coordinator')
    from public.users u
    where u.id = (select auth.uid())
    limit 1
  ), false);
$$;

revoke all on function public.is_manager_or_admin() from public;
grant execute on function public.is_manager_or_admin() to authenticated;
grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.quote_requests to authenticated;
grant select, insert, update, delete on table public.quote_request_items to authenticated;

alter table public.quote_requests enable row level security;
alter table public.quote_request_items enable row level security;

drop policy if exists quote_requests_write_admin on public.quote_requests;
drop policy if exists quote_requests_write_manager_or_admin on public.quote_requests;
create policy quote_requests_write_manager_or_admin
  on public.quote_requests for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists quote_request_items_write_admin on public.quote_request_items;
drop policy if exists quote_request_items_write_manager_or_admin on public.quote_request_items;
create policy quote_request_items_write_manager_or_admin
  on public.quote_request_items for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

commit;

-- Verificação: deve mostrar as duas policies manager_or_admin como permissivas.
select schemaname, tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and tablename in ('quote_requests', 'quote_request_items')
order by tablename, policyname;
