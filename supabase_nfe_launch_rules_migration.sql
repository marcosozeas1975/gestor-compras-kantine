-- Gestor de Compras Kantine — regras de lançamento de NF-e (Takeat + Hands)
-- Migração idempotente e não destrutiva. Aplicada via Supabase em 2026-11-30.
--
-- 1) takeat_inputs: catálogo de insumos da Takeat por loja (a API só expõe nome).
-- 2) supplier_item_rules: "de-para" por fornecedor — item da NF (código do
--    fornecedor) → produto do gestor + insumo da Takeat + fator de conversão.
-- 3) supplier_finance_defaults: padrão da Hands por fornecedor.
-- 4) takeat_nfe_imports: aprovação e marcas de lançamento na Takeat e na Hands.

create table if not exists public.takeat_inputs (
  restaurant_id text not null,
  name text not null,
  unit text,
  category text,
  is_master boolean not null default false,
  active boolean not null default true,
  synced_at timestamptz not null default now(),
  primary key (restaurant_id, name)
);

create table if not exists public.supplier_item_rules (
  id text primary key default (gen_random_uuid()::text),
  supplier_id text not null references public.suppliers(id) on delete cascade,
  restaurant_id text not null default '40695',
  supplier_item_code text not null,
  supplier_item_description text,
  nfe_unit text,
  product_id text references public.products(id) on delete set null,
  takeat_input_name text,
  takeat_unit text,
  conversion_factor numeric(14,6) not null default 1 check (conversion_factor > 0),
  notes text,
  updated_by uuid references auth.users(id) on delete set null,
  updated_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (supplier_id, restaurant_id, supplier_item_code)
);

create index if not exists supplier_item_rules_supplier_idx
  on public.supplier_item_rules (supplier_id);

create table if not exists public.supplier_finance_defaults (
  supplier_id text primary key references public.suppliers(id) on delete cascade,
  hands_account text,
  payment_kind text check (payment_kind is null or payment_kind in ('despesa_financeira', 'cartao_credito')),
  notes text,
  updated_by uuid references auth.users(id) on delete set null,
  updated_by_name text,
  updated_at timestamptz not null default now()
);

alter table public.takeat_nfe_imports
  add column if not exists billing_json jsonb not null default '{}'::jsonb,
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by uuid references auth.users(id) on delete set null,
  add column if not exists approved_by_name text,
  add column if not exists takeat_posted_at timestamptz,
  add column if not exists takeat_posted_by_name text,
  add column if not exists hands_posted_at timestamptz,
  add column if not exists hands_posted_by_name text,
  add column if not exists hands_account text,
  add column if not exists payment_kind text,
  add column if not exists launch_notes text;

-- RLS: leitura para usuários logados; escrita para gestores e administradores,
-- no mesmo padrão das demais tabelas do app.
alter table public.takeat_inputs enable row level security;
alter table public.supplier_item_rules enable row level security;
alter table public.supplier_finance_defaults enable row level security;

grant select, insert, update, delete on public.takeat_inputs to authenticated;
grant select, insert, update, delete on public.supplier_item_rules to authenticated;
grant select, insert, update, delete on public.supplier_finance_defaults to authenticated;

drop policy if exists takeat_inputs_select_authenticated on public.takeat_inputs;
create policy takeat_inputs_select_authenticated on public.takeat_inputs
  for select to authenticated using (true);
drop policy if exists takeat_inputs_write_manager_or_admin on public.takeat_inputs;
create policy takeat_inputs_write_manager_or_admin on public.takeat_inputs
  for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists supplier_item_rules_select_authenticated on public.supplier_item_rules;
create policy supplier_item_rules_select_authenticated on public.supplier_item_rules
  for select to authenticated using (true);
drop policy if exists supplier_item_rules_write_manager_or_admin on public.supplier_item_rules;
create policy supplier_item_rules_write_manager_or_admin on public.supplier_item_rules
  for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists supplier_finance_defaults_select_authenticated on public.supplier_finance_defaults;
create policy supplier_finance_defaults_select_authenticated on public.supplier_finance_defaults
  for select to authenticated using (true);
drop policy if exists supplier_finance_defaults_write_manager_or_admin on public.supplier_finance_defaults;
create policy supplier_finance_defaults_write_manager_or_admin on public.supplier_finance_defaults
  for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));
