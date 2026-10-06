-- ============================================================
-- Gestor de Compras Kantine — reparo do fluxo de cotações
-- ============================================================
-- Execute no Supabase Dashboard > SQL Editor.
--
-- Objetivo:
--   1) garantir as tabelas usadas pela geração, edição e retorno de cotações;
--   2) adicionar unit_price aos itens da cotação;
--   3) garantir que admin, gerente e coordenador possam gravar cotações;
--   4) não apagar nem recriar registros existentes.
--
-- Este script é idempotente: pode ser executado novamente com segurança.
-- Execute-o depois de supabase_setup.sql e, se aplicável,
-- supabase_users_migration.sql.
-- Nunca cole a service_role/secret key no aplicativo.
-- ============================================================

begin;

-- O fluxo depende da estrutura principal já existente.
do $$
begin
  if to_regclass('public.suppliers') is null
     or to_regclass('public.products') is null
     or to_regclass('public.purchase_orders') is null then
    raise exception
      'Execute primeiro o supabase_setup.sql: suppliers, products ou purchase_orders não existe.';
  end if;
end
$$;

-- ------------------------------------------------------------
-- 1) Tabela principal de solicitações de cotação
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

alter table public.quote_requests
  add column if not exists supplier_id text;
alter table public.quote_requests
  add column if not exists order_date date not null default current_date;
alter table public.quote_requests
  add column if not exists created_at timestamptz not null default now();
alter table public.quote_requests
  add column if not exists sent_at timestamptz;
alter table public.quote_requests
  add column if not exists status text not null default 'sent';
alter table public.quote_requests
  add column if not exists converted_purchase_order_id text;
alter table public.quote_requests
  add column if not exists message text not null default '';
alter table public.quote_requests
  add column if not exists created_by uuid;

-- Bases muito antigas podem ter uma restrição de status incompleta.
alter table public.quote_requests
  drop constraint if exists quote_requests_status_check;
alter table public.quote_requests
  add constraint quote_requests_status_check
  check (status in ('sent', 'awaiting_response', 'responded', 'converted'));

-- ------------------------------------------------------------
-- 2) Itens editáveis da cotação
-- ------------------------------------------------------------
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

alter table public.quote_request_items
  add column if not exists quote_request_id text;
alter table public.quote_request_items
  add column if not exists product_id text;
alter table public.quote_request_items
  add column if not exists product_name_snapshot text;
alter table public.quote_request_items
  add column if not exists unit text not null default 'UN';
alter table public.quote_request_items
  add column if not exists quantity numeric(14,3);
alter table public.quote_request_items
  add column if not exists unit_price numeric(14,4);
alter table public.quote_request_items
  add column if not exists notes text;

comment on column public.quote_request_items.unit_price is
  'Preço unitário opcional editado na cotação antes da geração do pedido';

create index if not exists quote_request_items_request_idx
  on public.quote_request_items (quote_request_id);
create index if not exists quote_request_items_product_idx
  on public.quote_request_items (product_id);

-- ------------------------------------------------------------
-- 3) Tabela de retornos de cotação
-- ------------------------------------------------------------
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

alter table public.quote_responses
  add column if not exists quote_request_id text;
alter table public.quote_responses
  add column if not exists received_at timestamptz not null default now();
alter table public.quote_responses
  add column if not exists source text not null default 'manual';
alter table public.quote_responses
  add column if not exists source_file_name text;
alter table public.quote_responses
  add column if not exists raw_text text not null default '';
alter table public.quote_responses
  add column if not exists payment_condition text;
alter table public.quote_responses
  add column if not exists payment_method text;
alter table public.quote_responses
  add column if not exists delivery_deadline text;
alter table public.quote_responses
  add column if not exists notes text;
alter table public.quote_responses
  add column if not exists received_by uuid;

-- Corrige o caso histórico em que raw_text ficou nulo.
update public.quote_responses
set raw_text = ''
where raw_text is null;

alter table public.quote_responses
  alter column raw_text set default '',
  alter column raw_text set not null;

-- ------------------------------------------------------------
-- 4) Linhas reconhecidas dos retornos
-- ------------------------------------------------------------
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

alter table public.quote_response_lines
  add column if not exists response_id text;
alter table public.quote_response_lines
  add column if not exists product_id text;
alter table public.quote_response_lines
  add column if not exists product_name text;
alter table public.quote_response_lines
  add column if not exists unit text not null default 'UN';
alter table public.quote_response_lines
  add column if not exists requested_quantity numeric(14,3);
alter table public.quote_response_lines
  add column if not exists quoted_quantity numeric(14,3);
alter table public.quote_response_lines
  add column if not exists unit_price numeric(14,2);
alter table public.quote_response_lines
  add column if not exists total_price numeric(14,2);
alter table public.quote_response_lines
  add column if not exists notes text;
alter table public.quote_response_lines
  add column if not exists quoted boolean not null default true;
alter table public.quote_response_lines
  add column if not exists match_status text not null default 'matched';
alter table public.quote_response_lines
  add column if not exists confidence numeric(5,4) not null default 1;

create index if not exists quote_response_lines_response_idx
  on public.quote_response_lines (response_id);

-- ------------------------------------------------------------
-- 5) Seleção de propostas para o pedido
-- ------------------------------------------------------------
create table if not exists public.selected_quote_lines (
  product_id text primary key references public.products(id) on delete cascade,
  response_line_id text not null references public.quote_response_lines(id) on delete cascade,
  selected_at timestamptz not null default now(),
  selected_by uuid references auth.users(id) on delete set null
);

alter table public.selected_quote_lines
  add column if not exists response_line_id text;
alter table public.selected_quote_lines
  add column if not exists selected_at timestamptz not null default now();
alter table public.selected_quote_lines
  add column if not exists selected_by uuid;

-- Bases que receberam apenas parte da operação colaborativa podem ainda não
-- ter estas colunas. A geração de cotação não deve ficar bloqueada por isso.
alter table public.weekly_demand_items
  add column if not exists supplier_id text references public.suppliers(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists current_price numeric(14,2);
alter table public.weekly_demand_items
  add column if not exists requested_at timestamptz not null default now();
alter table public.weekly_demand_items
  add column if not exists requester_id uuid references auth.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists requester_name_snapshot text;
alter table public.weekly_demand_items
  add column if not exists buyer_id uuid references auth.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists buyer_name_snapshot text;

-- ------------------------------------------------------------
-- 6) Funções de autorização compatíveis com users/profiles
-- ------------------------------------------------------------
-- public.users é a fonte oficial nas instalações novas. O fallback para
-- public.profiles mantém o fluxo funcionando se a migração de usuários ainda
-- não tiver sido executada.
create or replace function public.current_profile_role()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result_role text;
begin
  if to_regclass('public.users') is not null then
    execute $query$
      select u.role
      from public.users u
      where u.id = $1
        and u.is_active = true
      limit 1
    $query$
    into result_role
    using auth.uid();
  end if;

  if result_role is null and to_regclass('public.profiles') is not null then
    execute $query$
      select p.role
      from public.profiles p
      where p.id = $1
        and p.is_active = true
      limit 1
    $query$
    into result_role
    using auth.uid();
  end if;

  return result_role;
end;
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_profile_role() = 'admin', false);
$$;

create or replace function public.is_manager_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_profile_role() in ('admin', 'manager', 'coordinator'), false);
$$;

revoke all on function public.current_profile_role() from public;
revoke all on function public.is_admin() from public;
revoke all on function public.is_manager_or_admin() from public;
grant execute on function public.current_profile_role() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_manager_or_admin() to authenticated;

-- ------------------------------------------------------------
-- 7) Grants e RLS das tabelas de cotação
-- ------------------------------------------------------------
grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.quote_requests to authenticated;
grant select, insert, update, delete on table public.quote_request_items to authenticated;
grant select, insert, update, delete on table public.quote_responses to authenticated;
grant select, insert, update, delete on table public.quote_response_lines to authenticated;
grant select, insert, update, delete on table public.selected_quote_lines to authenticated;
grant all on table public.quote_requests to service_role;
grant all on table public.quote_request_items to service_role;
grant all on table public.quote_responses to service_role;
grant all on table public.quote_response_lines to service_role;
grant all on table public.selected_quote_lines to service_role;

alter table public.quote_requests enable row level security;
alter table public.quote_request_items enable row level security;
alter table public.quote_responses enable row level security;
alter table public.quote_response_lines enable row level security;
alter table public.selected_quote_lines enable row level security;

-- Qualquer usuário autenticado pode consultar as cotações da operação.
drop policy if exists quote_requests_select_authenticated on public.quote_requests;
create policy quote_requests_select_authenticated
  on public.quote_requests for select to authenticated
  using (true);

drop policy if exists quote_request_items_select_authenticated on public.quote_request_items;
create policy quote_request_items_select_authenticated
  on public.quote_request_items for select to authenticated
  using (true);

drop policy if exists quote_responses_select_authenticated on public.quote_responses;
create policy quote_responses_select_authenticated
  on public.quote_responses for select to authenticated
  using (true);

drop policy if exists quote_response_lines_select_authenticated on public.quote_response_lines;
create policy quote_response_lines_select_authenticated
  on public.quote_response_lines for select to authenticated
  using (true);

drop policy if exists selected_quote_lines_select_authenticated on public.selected_quote_lines;
create policy selected_quote_lines_select_authenticated
  on public.selected_quote_lines for select to authenticated
  using (true);

-- Todos os perfis operacionais podem gerar, editar, excluir e responder cotações.
drop policy if exists quote_requests_write_admin on public.quote_requests;
drop policy if exists quote_requests_write_manager_or_admin on public.quote_requests;
create policy quote_requests_write_manager_or_admin
  on public.quote_requests for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists quote_request_items_write_admin on public.quote_request_items;
drop policy if exists quote_request_items_write_manager_or_admin on public.quote_request_items;
create policy quote_request_items_write_manager_or_admin
  on public.quote_request_items for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists quote_responses_write_admin on public.quote_responses;
drop policy if exists quote_responses_write_manager_or_admin on public.quote_responses;
create policy quote_responses_write_manager_or_admin
  on public.quote_responses for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists quote_response_lines_write_admin on public.quote_response_lines;
drop policy if exists quote_response_lines_write_manager_or_admin on public.quote_response_lines;
create policy quote_response_lines_write_manager_or_admin
  on public.quote_response_lines for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists selected_quote_lines_write_admin on public.selected_quote_lines;
drop policy if exists selected_quote_lines_write_manager_or_admin on public.selected_quote_lines;
create policy selected_quote_lines_write_manager_or_admin
  on public.selected_quote_lines for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

commit;

-- ============================================================
-- 8) Verificação após a execução
-- ============================================================
-- Execute estas consultas separadamente se quiser confirmar o resultado.

select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'quote_requests',
    'quote_request_items',
    'quote_responses',
    'quote_response_lines',
    'selected_quote_lines'
  )
order by table_name;

select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in (
    'quote_requests',
    'quote_request_items',
    'quote_responses',
    'quote_response_lines',
    'selected_quote_lines'
  )
order by table_name, ordinal_position;

select
  (select count(*) from public.quote_requests) as quote_requests,
  (select count(*) from public.quote_request_items) as quote_request_items,
  (select count(*) from public.quote_responses) as quote_responses,
  (select count(*) from public.quote_response_lines) as quote_response_lines,
  (select count(*) from public.selected_quote_lines) as selected_quote_lines;
