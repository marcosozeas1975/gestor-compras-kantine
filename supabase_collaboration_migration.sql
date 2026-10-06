-- ============================================================
-- Gestor de Compras Kantine — operação colaborativa
-- ============================================================
-- Execute no Supabase SQL Editor DEPOIS de:
--   1) supabase_setup.sql
--   2) supabase_users_migration.sql
--
-- Esta migração:
--   • compartilha a demanda semanal entre gerente/coordenadoras e compras;
--   • adiciona comprador em cada item efetivamente comprado;
--   • permite que usuários manager operem as mesmas telas de compras;
--   • mantém Configurações/Usuários exclusiva para admin;
--   • cria uma RPC segura para listar compradores ativos sem expor senha.
-- ============================================================

-- Campos da demanda que precisam acompanhar a negociação colaborativa.
alter table public.weekly_demand_items
  add column if not exists supplier_id text references public.suppliers(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists current_price numeric(14,2);
alter table public.weekly_demand_items
  add column if not exists requested_at timestamptz not null default now();
alter table public.weekly_demand_items
  add column if not exists buyer_id uuid references public.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists buyer_name_snapshot text;
alter table public.weekly_demand_items
  add column if not exists requester_id uuid references public.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists requester_name_snapshot text;

-- Comprador e nome de auditoria ficam no item final, não apenas no pedido.
alter table public.purchase_order_items
  add column if not exists buyer_id uuid references public.users(id) on delete set null;
alter table public.purchase_order_items
  add column if not exists buyer_name_snapshot text;
alter table public.purchase_order_items
  add column if not exists requester_id uuid references public.users(id) on delete set null;
alter table public.purchase_order_items
  add column if not exists requester_name_snapshot text;

-- O histórico por produto também conserva as duas identidades.
alter table public.purchase_history
  add column if not exists buyer_id uuid references public.users(id) on delete set null;
alter table public.purchase_history
  add column if not exists buyer_name_snapshot text;
alter table public.purchase_history
  add column if not exists requester_id uuid references public.users(id) on delete set null;
alter table public.purchase_history
  add column if not exists requester_name_snapshot text;

-- Todas as autorizações de dados operacionais usam public.users.
create or replace function public.current_profile_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select u.role
  from public.users u
  where u.id = (select auth.uid())
    and u.is_active = true
  limit 1;
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select public.current_profile_role() = 'admin'), false);
$$;

create or replace function public.is_manager_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select public.current_profile_role() in ('admin', 'manager', 'coordinator')), false);
$$;

revoke all on function public.current_profile_role() from public;
revoke all on function public.is_admin() from public;
revoke all on function public.is_manager_or_admin() from public;
grant execute on function public.current_profile_role() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_manager_or_admin() to authenticated;

-- Lista mínima e segura para os campos "Comprador". Não retorna senha, token
-- ou qualquer dado de autenticação.
create or replace function public.list_active_buyers()
returns table (id uuid, name text, email text, role text)
language sql
stable
security definer
set search_path = public
as $$
  select u.id, u.name, u.email, u.role
  from public.users u
  where u.is_active = true
  order by case when u.role = 'admin' then 0 else 1 end, lower(u.name), lower(u.email);
$$;

revoke all on function public.list_active_buyers() from public;
grant execute on function public.list_active_buyers() to authenticated;

-- Gerentes/coordenadoras podem operar dados da rotina de compras.
-- A tabela app_settings e public.users continuam protegidas pelas políticas
-- administrativas já existentes.
drop policy if exists suppliers_write_admin on public.suppliers;
drop policy if exists suppliers_write_manager_or_admin on public.suppliers;
create policy suppliers_write_manager_or_admin
  on public.suppliers for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists products_write_admin on public.products;
drop policy if exists products_write_manager_or_admin on public.products;
create policy products_write_manager_or_admin
  on public.products for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists supplier_product_links_write_admin on public.supplier_product_links;
drop policy if exists supplier_product_links_write_manager_or_admin on public.supplier_product_links;
create policy supplier_product_links_write_manager_or_admin
  on public.supplier_product_links for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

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

drop policy if exists quote_responses_write_admin on public.quote_responses;
drop policy if exists quote_responses_write_manager_or_admin on public.quote_responses;
create policy quote_responses_write_manager_or_admin
  on public.quote_responses for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists quote_response_lines_write_admin on public.quote_response_lines;
drop policy if exists quote_response_lines_write_manager_or_admin on public.quote_response_lines;
create policy quote_response_lines_write_manager_or_admin
  on public.quote_response_lines for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists selected_quote_lines_write_admin on public.selected_quote_lines;
drop policy if exists selected_quote_lines_write_manager_or_admin on public.selected_quote_lines;
create policy selected_quote_lines_write_manager_or_admin
  on public.selected_quote_lines for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists purchase_orders_write_admin on public.purchase_orders;
drop policy if exists purchase_orders_write_manager_or_admin on public.purchase_orders;
create policy purchase_orders_write_manager_or_admin
  on public.purchase_orders for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists purchase_order_items_write_admin on public.purchase_order_items;
drop policy if exists purchase_order_items_write_manager_or_admin on public.purchase_order_items;
create policy purchase_order_items_write_manager_or_admin
  on public.purchase_order_items for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists purchase_history_write_admin on public.purchase_history;
drop policy if exists purchase_history_write_manager_or_admin on public.purchase_history;
create policy purchase_history_write_manager_or_admin
  on public.purchase_history for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists quote_history_write_admin on public.quote_history;
drop policy if exists quote_history_write_manager_or_admin on public.quote_history;
create policy quote_history_write_manager_or_admin
  on public.quote_history for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

-- Conferência opcional:
-- select * from public.list_active_buyers();
-- select column_name from information_schema.columns
-- where table_schema = 'public' and table_name in ('weekly_demand_items','purchase_order_items')
-- order by table_name, ordinal_position;
