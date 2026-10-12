-- ============================================================
-- Gestor de Compras Kantine — configuração inicial do Supabase
-- ============================================================
-- Execute este arquivo no Supabase Dashboard > SQL Editor.
--
-- O script é idempotente: pode ser executado novamente sem apagar
-- dados existentes. Ele cria a estrutura online, RLS, perfis de
-- usuários, demandas, fornecedores, produtos, cotações, compras
-- e históricos.
--
-- IMPORTANTE SOBRE AUTENTICAÇÃO
-- 1. O Supabase Auth é o responsável por senhas e sessões.
-- 2. Este SQL NÃO grava senha nem cria usuário dentro de auth.users.
-- 3. Crie contato@mogsis.com.br em Authentication > Users com a
--    senha provisória 123456 e e-mail confirmado. O gatilho abaixo
--    criará o perfil e o tornará admin automaticamente.
-- 4. A aplicação ainda precisa ser migrada do localStorage para o
--    SDK do Supabase. Colar URL e anon key na tela não faz essa
--    migração sozinho.
-- 5. Nunca coloque a service_role/secret key no navegador.
-- ============================================================

-- ------------------------------------------------------------
-- 0) Extensão para UUIDs
-- ------------------------------------------------------------
create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1) Perfil público dos usuários autenticados
-- ------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '',
  email text not null default '',
  role text not null default 'manager'
    check (role in ('admin', 'manager', 'coordinator')),
  is_active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);

create unique index if not exists profiles_email_lower_unique
  on public.profiles (lower(email));

-- Permite o perfil operacional "coordinator" também em bases já criadas.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'manager', 'coordinator'));

-- ------------------------------------------------------------
-- 2) Configurações gerais da ferramenta
-- ------------------------------------------------------------
create table if not exists public.app_settings (
  id boolean primary key default true check (id = true),
  app_name text not null default 'Gestor de Compras Kantine',
  logo_url text,
  enforce_password_change_on_first_login boolean not null default true,
  default_initial_password_label text not null default '123456',
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

insert into public.app_settings (id, app_name, enforce_password_change_on_first_login)
values (true, 'Gestor de Compras Kantine', true)
on conflict (id) do nothing;

-- ------------------------------------------------------------
-- 3) Fornecedores e catálogo
-- ------------------------------------------------------------
create table if not exists public.suppliers (
  id text primary key default (gen_random_uuid()::text),
  name text not null,
  tax_document text,
  contact_name text,
  email text,
  phone text,
  payment_condition text,
  payment_method text,
  delivery_deadline text,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);

create index if not exists suppliers_name_lower_idx
  on public.suppliers (lower(name));
create index if not exists suppliers_tax_document_digits_idx
  on public.suppliers ((regexp_replace(coalesce(tax_document, ''), '[^0-9]', '', 'g')))
  where tax_document is not null;

create table if not exists public.products (
  id text primary key default (gen_random_uuid()::text),
  name text not null,
  category text not null default 'Geral',
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  takeat_sku text,
  takeat_barcode text,
  item_type text not null default 'product'
    check (item_type in ('product', 'subproduct')),
  parent_product_id text references public.products(id) on delete set null,
  inventory_only boolean not null default false,
  default_supplier_id text references public.suppliers(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);

create index if not exists products_name_lower_idx
  on public.products (lower(name));
create index if not exists products_category_idx
  on public.products (category);
create index if not exists products_parent_product_idx
  on public.products (parent_product_id);

create table if not exists public.supplier_product_links (
  id text primary key default (gen_random_uuid()::text),
  product_id text not null references public.products(id) on delete cascade,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  linked_at timestamptz not null default now(),
  source text not null default 'manual'
    check (source in ('manual', 'imported', 'purchase')),
  linked_by uuid references auth.users(id) on delete set null,
  unique (product_id, supplier_id)
);

create index if not exists supplier_product_links_supplier_idx
  on public.supplier_product_links (supplier_id);
create index if not exists supplier_product_links_product_idx
  on public.supplier_product_links (product_id);

-- ------------------------------------------------------------
-- 4) Sugestões de produtos pendentes de aprovação
-- ------------------------------------------------------------
create table if not exists public.pending_product_suggestions (
  id text primary key default (gen_random_uuid()::text),
  name text not null,
  category text not null default 'Geral',
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  created_at timestamptz not null default now(),
  submitted_by_role text not null default 'manager'
    check (submitted_by_role in ('manager', 'admin')),
  submitted_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  approved_product_id text references public.products(id) on delete set null,
  rejected_at timestamptz,
  rejected_by uuid references auth.users(id) on delete set null
);

create table if not exists public.pending_product_suggestion_suppliers (
  suggestion_id text not null references public.pending_product_suggestions(id) on delete cascade,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  primary key (suggestion_id, supplier_id)
);

-- ------------------------------------------------------------
-- 5) Demandas semanais da gerente
-- ------------------------------------------------------------
create table if not exists public.weekly_demands (
  id text primary key default (gen_random_uuid()::text),
  order_date date not null default current_date,
  title text not null default 'Checklist de Compras',
  status text not null default 'draft'
    check (status in ('draft', 'sent', 'received', 'closed')),
  generated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.weekly_demand_items (
  id text primary key default (gen_random_uuid()::text),
  demand_id text not null references public.weekly_demands(id) on delete cascade,
  product_id text not null references public.products(id) on delete restrict,
  product_name_snapshot text not null,
  category_snapshot text not null default 'Geral',
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  desired_quantity numeric(14,3),
  last_purchased_quantity numeric(14,3),
  requested_at timestamptz not null default now(),
  current_price numeric(14,2),
  supplier_id text references public.suppliers(id) on delete set null,
  requester_id uuid references auth.users(id) on delete set null,
  requester_name_snapshot text,
  buyer_id uuid references auth.users(id) on delete set null,
  buyer_name_snapshot text,
  notes text,
  sort_order integer not null default 0
);

create index if not exists weekly_demand_items_demand_idx
  on public.weekly_demand_items (demand_id, sort_order);

-- ------------------------------------------------------------
-- 6) Pedidos de compra finalizados por fornecedor
-- ------------------------------------------------------------
create table if not exists public.purchase_orders (
  id text primary key default (gen_random_uuid()::text),
  order_date date not null default current_date,
  recorded_at timestamptz not null default now(),
  week_label text not null,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  source text not null default 'weekly'
    check (source in ('weekly', 'manual', 'operational', 'regularization')),
  takeat_nfe_import_id text,
  regularization_reason_code text,
  regularization_reason text,
  order_status text not null default 'active'
    check (order_status in ('active', 'cancelled')),
  cancellation_reason text,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id) on delete set null,
  cancelled_by_name_snapshot text,
  check (order_status = 'active' or nullif(btrim(cancellation_reason), '') is not null),
  total_amount numeric(14,2) not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  reopened_at timestamptz,
  reopened_by uuid references auth.users(id) on delete set null
);

create index if not exists purchase_orders_supplier_date_idx
  on public.purchase_orders (supplier_id, order_date desc);

create table if not exists public.purchase_order_items (
  id text primary key default (gen_random_uuid()::text),
  purchase_order_id text not null references public.purchase_orders(id) on delete cascade,
  product_id text not null references public.products(id) on delete restrict,
  product_name_snapshot text not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  quantity_requested numeric(14,3),
  quantity_bought numeric(14,3) not null,
  price_paid numeric(14,2),
  supplier_id text not null references public.suppliers(id) on delete restrict,
  requester_id uuid references auth.users(id) on delete set null,
  requester_name_snapshot text,
  buyer_id uuid references auth.users(id) on delete set null,
  buyer_name_snapshot text,
  notes text
);

create index if not exists purchase_order_items_product_idx
  on public.purchase_order_items (product_id);

-- ------------------------------------------------------------
-- 7) Cotações enviadas e respostas reconhecidas
-- ------------------------------------------------------------
create table if not exists public.quote_requests (
  id text primary key default (gen_random_uuid()::text),
  supplier_id text not null references public.suppliers(id) on delete restrict,
  order_date date not null default current_date,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  status text not null default 'sent'
    check (status in ('sent', 'awaiting_response', 'responded', 'converted')),
  converted_purchase_order_id text references public.purchase_orders(id) on delete set null,
  message text not null default '',
  created_by uuid references auth.users(id) on delete set null
);

create table if not exists public.quote_request_items (
  id text primary key default (gen_random_uuid()::text),
  quote_request_id text not null references public.quote_requests(id) on delete cascade,
  product_id text not null references public.products(id) on delete restrict,
  product_name_snapshot text not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  quantity numeric(14,3) not null,
  unit_price numeric(14,4),
  notes text
);

create table if not exists public.quote_responses (
  id text primary key default (gen_random_uuid()::text),
  quote_request_id text not null unique references public.quote_requests(id) on delete cascade,
  received_at timestamptz not null default now(),
  source text not null default 'manual'
    check (source in ('manual', 'text', 'csv', 'xlsx', 'json', 'pdf', 'image-ocr')),
  source_file_name text,
  raw_text text not null default '',
  payment_condition text,
  payment_method text,
  delivery_deadline text,
  notes text,
  received_by uuid references auth.users(id) on delete set null
);

create table if not exists public.quote_response_lines (
  id text primary key default (gen_random_uuid()::text),
  response_id text not null references public.quote_responses(id) on delete cascade,
  product_id text references public.products(id) on delete set null,
  product_name text not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  requested_quantity numeric(14,3),
  quoted_quantity numeric(14,3),
  unit_price numeric(14,2),
  total_price numeric(14,2),
  notes text,
  quoted boolean not null default true,
  match_status text not null default 'matched'
    check (match_status in ('matched', 'ambiguous', 'unmatched')),
  confidence numeric(5,4) not null default 1
    check (confidence >= 0 and confidence <= 1)
);

create table if not exists public.selected_quote_lines (
  product_id text primary key references public.products(id) on delete cascade,
  response_line_id text not null references public.quote_response_lines(id) on delete cascade,
  selected_at timestamptz not null default now(),
  selected_by uuid references auth.users(id) on delete set null
);

-- ------------------------------------------------------------
-- 8) Históricos de preços pagos e de cotações
-- ------------------------------------------------------------
create table if not exists public.purchase_history (
  id text primary key default (gen_random_uuid()::text),
  product_id text not null references public.products(id) on delete restrict,
  purchase_order_id text references public.purchase_orders(id) on delete cascade,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  purchase_date date not null,
  week_label text not null,
  quantity_requested numeric(14,3),
  quantity_bought numeric(14,3),
  price_paid numeric(14,2),
  requester_id uuid references auth.users(id) on delete set null,
  requester_name_snapshot text,
  buyer_id uuid references auth.users(id) on delete set null,
  buyer_name_snapshot text,
  created_at timestamptz not null default now()
);

create index if not exists purchase_history_product_date_idx
  on public.purchase_history (product_id, purchase_date desc);
create index if not exists purchase_history_supplier_date_idx
  on public.purchase_history (supplier_id, purchase_date desc);

create table if not exists public.quote_history (
  id text primary key default (gen_random_uuid()::text),
  product_id text not null references public.products(id) on delete restrict,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  purchase_order_id text references public.purchase_orders(id) on delete cascade,
  quote_date date not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  quantity numeric(14,3),
  price numeric(14,2),
  notes text,
  source text not null default 'manual'
    check (source in ('manual', 'imported')),
  created_at timestamptz not null default now()
);

create index if not exists quote_history_product_supplier_date_idx
  on public.quote_history (product_id, supplier_id, quote_date desc);

-- ------------------------------------------------------------
-- 9) Funções de autorização
-- ------------------------------------------------------------
create or replace function public.current_profile_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.role
  from public.profiles p
  where p.id = (select auth.uid())
    and p.is_active = true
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

-- ------------------------------------------------------------
-- 10) Criação automática de perfil ao criar usuário no Auth
-- ------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_role text;
begin
  requested_role := case
    when lower(coalesce(new.email, '')) = 'contato@mogsis.com.br' then 'admin'
    when new.raw_app_meta_data ->> 'role' in ('admin', 'manager', 'coordinator')
      then new.raw_app_meta_data ->> 'role'
    else 'manager'
  end;

  insert into public.profiles (
    id,
    name,
    email,
    role,
    is_active,
    must_change_password
  )
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name', ''),
    coalesce(new.email, ''),
    requested_role,
    true,
    true
  )
  on conflict (id) do update set
    name = excluded.name,
    email = excluded.email,
    role = case
      when lower(excluded.email) = 'contato@mogsis.com.br' then 'admin'
      else public.profiles.role
    end,
    updated_at = now();

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Cria perfis para usuários Auth que já existiam antes deste script.
insert into public.profiles (id, name, email, role, is_active, must_change_password)
select
  u.id,
  coalesce(u.raw_user_meta_data ->> 'name', u.raw_user_meta_data ->> 'full_name', ''),
  coalesce(u.email, ''),
  case when lower(coalesce(u.email, '')) = 'contato@mogsis.com.br' then 'admin' else 'manager' end,
  true,
  true
from auth.users u
on conflict (id) do update set
  email = excluded.email,
  name = case when public.profiles.name = '' then excluded.name else public.profiles.name end;

-- Se o usuário principal já foi criado no Dashboard, promove-o agora.
update public.profiles
set role = 'admin',
    is_active = true,
    must_change_password = true,
    updated_at = now()
where lower(email) = 'contato@mogsis.com.br';

-- O frontend deve chamar esta função depois de auth.updateUser({ password }).
create or replace function public.complete_password_change()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles
  set must_change_password = false,
      updated_at = now()
  where id = (select auth.uid());
end;
$$;

revoke all on function public.complete_password_change() from public;
grant execute on function public.complete_password_change() to authenticated;

-- O admin pode marcar o perfil como exigindo troca após um reset.
-- A alteração da senha em auth.users deve ser feita por uma função segura
-- de servidor usando auth.admin.updateUserById; nunca pela anon key.
create or replace function public.admin_mark_password_reset(target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Apenas administradores podem resetar senhas';
  end if;

  update public.profiles
  set must_change_password = true,
      updated_at = now()
  where id = target_user_id;
end;
$$;

revoke all on function public.admin_mark_password_reset(uuid) from public;
grant execute on function public.admin_mark_password_reset(uuid) to authenticated;

-- ------------------------------------------------------------
-- 11) Atualização automática de updated_at
-- ------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute procedure public.set_updated_at();

drop trigger if exists app_settings_set_updated_at on public.app_settings;
create trigger app_settings_set_updated_at
  before update on public.app_settings
  for each row execute procedure public.set_updated_at();

drop trigger if exists suppliers_set_updated_at on public.suppliers;
create trigger suppliers_set_updated_at
  before update on public.suppliers
  for each row execute procedure public.set_updated_at();

drop trigger if exists products_set_updated_at on public.products;
create trigger products_set_updated_at
  before update on public.products
  for each row execute procedure public.set_updated_at();

drop trigger if exists weekly_demands_set_updated_at on public.weekly_demands;
create trigger weekly_demands_set_updated_at
  before update on public.weekly_demands
  for each row execute procedure public.set_updated_at();

-- ------------------------------------------------------------
-- 12) Grants mínimos para o Data API
-- ------------------------------------------------------------
revoke all on schema public from anon;
grant usage on schema public to authenticated;

grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;

-- ------------------------------------------------------------
-- 13) Row Level Security
-- ------------------------------------------------------------
-- Toda tabela pública exposta deve ter RLS habilitado.
alter table public.profiles enable row level security;
alter table public.app_settings enable row level security;
alter table public.suppliers enable row level security;
alter table public.products enable row level security;
alter table public.supplier_product_links enable row level security;
alter table public.pending_product_suggestions enable row level security;
alter table public.pending_product_suggestion_suppliers enable row level security;
alter table public.weekly_demands enable row level security;
alter table public.weekly_demand_items enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
alter table public.quote_requests enable row level security;
alter table public.quote_request_items enable row level security;
alter table public.quote_responses enable row level security;
alter table public.quote_response_lines enable row level security;
alter table public.selected_quote_lines enable row level security;
alter table public.purchase_history enable row level security;
alter table public.quote_history enable row level security;

-- Perfis: cada usuário vê o próprio perfil; admin vê todos.
drop policy if exists profiles_select_own_or_admin on public.profiles;
create policy profiles_select_own_or_admin
  on public.profiles for select to authenticated
  using ((select auth.uid()) = id or (select public.is_admin()));

drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin
  on public.profiles for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- Configuração: leitura autenticada; escrita somente admin.
drop policy if exists app_settings_select_authenticated on public.app_settings;
create policy app_settings_select_authenticated
  on public.app_settings for select to authenticated
  using (true);

drop policy if exists app_settings_write_admin on public.app_settings;
create policy app_settings_write_admin
  on public.app_settings for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- Catálogo e fornecedores: leitura para os dois perfis; alteração para admin.
drop policy if exists suppliers_select_authenticated on public.suppliers;
create policy suppliers_select_authenticated
  on public.suppliers for select to authenticated
  using (true);

drop policy if exists suppliers_write_admin on public.suppliers;
create policy suppliers_write_admin
  on public.suppliers for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists products_select_authenticated on public.products;
create policy products_select_authenticated
  on public.products for select to authenticated
  using (true);

drop policy if exists products_write_admin on public.products;
create policy products_write_admin
  on public.products for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists supplier_product_links_select_authenticated on public.supplier_product_links;
create policy supplier_product_links_select_authenticated
  on public.supplier_product_links for select to authenticated
  using (true);

drop policy if exists supplier_product_links_write_admin on public.supplier_product_links;
create policy supplier_product_links_write_admin
  on public.supplier_product_links for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- Sugestões: gerente/admin podem criar; admin aprova/rejeita.
drop policy if exists suggestions_select_authenticated on public.pending_product_suggestions;
create policy suggestions_select_authenticated
  on public.pending_product_suggestions for select to authenticated
  using (true);

drop policy if exists suggestions_insert_manager_or_admin on public.pending_product_suggestions;
create policy suggestions_insert_manager_or_admin
  on public.pending_product_suggestions for insert to authenticated
  with check ((select public.is_manager_or_admin()));

drop policy if exists suggestions_update_manager_or_admin on public.pending_product_suggestions;
create policy suggestions_update_manager_or_admin
  on public.pending_product_suggestions for update to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists suggestions_delete_manager_or_admin on public.pending_product_suggestions;
create policy suggestions_delete_manager_or_admin
  on public.pending_product_suggestions for delete to authenticated
  using ((select public.is_manager_or_admin()));

drop policy if exists suggestion_suppliers_select_authenticated on public.pending_product_suggestion_suppliers;
create policy suggestion_suppliers_select_authenticated
  on public.pending_product_suggestion_suppliers for select to authenticated
  using (true);

drop policy if exists suggestion_suppliers_write_manager_or_admin on public.pending_product_suggestion_suppliers;
create policy suggestion_suppliers_write_manager_or_admin
  on public.pending_product_suggestion_suppliers for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

-- Demandas semanais: gerente e admin podem operar.
drop policy if exists weekly_demands_all_manager_or_admin on public.weekly_demands;
create policy weekly_demands_all_manager_or_admin
  on public.weekly_demands for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists weekly_demand_items_all_manager_or_admin on public.weekly_demand_items;
create policy weekly_demand_items_all_manager_or_admin
  on public.weekly_demand_items for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

-- Cotações, compras e históricos: operação de compras somente admin.
drop policy if exists quote_requests_select_authenticated on public.quote_requests;
create policy quote_requests_select_authenticated
  on public.quote_requests for select to authenticated
  using (true);

drop policy if exists quote_requests_write_admin on public.quote_requests;
create policy quote_requests_write_admin
  on public.quote_requests for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists quote_request_items_select_authenticated on public.quote_request_items;
create policy quote_request_items_select_authenticated
  on public.quote_request_items for select to authenticated
  using (true);

drop policy if exists quote_request_items_write_admin on public.quote_request_items;
create policy quote_request_items_write_admin
  on public.quote_request_items for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists quote_responses_select_authenticated on public.quote_responses;
create policy quote_responses_select_authenticated
  on public.quote_responses for select to authenticated
  using (true);

drop policy if exists quote_responses_write_admin on public.quote_responses;
create policy quote_responses_write_admin
  on public.quote_responses for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists quote_response_lines_select_authenticated on public.quote_response_lines;
create policy quote_response_lines_select_authenticated
  on public.quote_response_lines for select to authenticated
  using (true);

drop policy if exists quote_response_lines_write_admin on public.quote_response_lines;
create policy quote_response_lines_write_admin
  on public.quote_response_lines for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists selected_quote_lines_select_authenticated on public.selected_quote_lines;
create policy selected_quote_lines_select_authenticated
  on public.selected_quote_lines for select to authenticated
  using (true);

drop policy if exists selected_quote_lines_write_admin on public.selected_quote_lines;
create policy selected_quote_lines_write_admin
  on public.selected_quote_lines for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists purchase_orders_select_authenticated on public.purchase_orders;
create policy purchase_orders_select_authenticated
  on public.purchase_orders for select to authenticated
  using (true);

drop policy if exists purchase_orders_write_admin on public.purchase_orders;
create policy purchase_orders_write_admin
  on public.purchase_orders for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists purchase_order_items_select_authenticated on public.purchase_order_items;
create policy purchase_order_items_select_authenticated
  on public.purchase_order_items for select to authenticated
  using (true);

drop policy if exists purchase_order_items_write_admin on public.purchase_order_items;
create policy purchase_order_items_write_admin
  on public.purchase_order_items for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists purchase_history_select_authenticated on public.purchase_history;
create policy purchase_history_select_authenticated
  on public.purchase_history for select to authenticated
  using (true);

drop policy if exists purchase_history_write_admin on public.purchase_history;
create policy purchase_history_write_admin
  on public.purchase_history for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists quote_history_select_authenticated on public.quote_history;
create policy quote_history_select_authenticated
  on public.quote_history for select to authenticated
  using (true);

drop policy if exists quote_history_write_admin on public.quote_history;
create policy quote_history_write_admin
  on public.quote_history for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- ============================================================
-- 14) Verificação rápida após executar
-- ============================================================
-- Estas consultas são opcionais e podem ser executadas separadamente:
--
-- select table_name
-- from information_schema.tables
-- where table_schema = 'public'
-- order by table_name;
--
-- select id, email, role, is_active, must_change_password
-- from public.profiles
-- order by created_at;
--
-- select * from public.app_settings;
-- ============================================================
