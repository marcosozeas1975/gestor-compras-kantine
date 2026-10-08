-- ============================================================
-- Gestor de Compras Kantine — reparo Takeat / pedidos espelho
-- Data: 2026-10-08
-- ============================================================
-- Execute este arquivo inteiro no Supabase Dashboard > SQL Editor.
-- É idempotente e não apaga dados.
-- Corrige exatamente os erros observados:
--   - products sem takeat_sku/takeat_barcode e campos do estoque;
--   - purchase_orders sem campos de regularização/cancelamento;
--   - constraint antiga que rejeita source = 'regularization';
--   - tabela takeat_nfe_imports inexistente.
-- ============================================================

begin;

create extension if not exists pgcrypto;

do $$
begin
  if to_regclass('public.products') is null then
    raise exception 'A tabela public.products não existe. Execute primeiro supabase_setup.sql.';
  end if;
  if to_regclass('public.suppliers') is null then
    raise exception 'A tabela public.suppliers não existe. Execute primeiro supabase_setup.sql.';
  end if;
  if to_regclass('public.purchase_orders') is null then
    raise exception 'A tabela public.purchase_orders não existe. Execute primeiro supabase_setup.sql.';
  end if;
  if to_regclass('public.purchase_order_items') is null then
    raise exception 'A tabela public.purchase_order_items não existe. Execute primeiro supabase_setup.sql.';
  end if;
end
$$;

-- 1) Campos do catálogo usados pelo de-para Takeat e pelo estoque.
alter table public.products add column if not exists takeat_sku text;
alter table public.products add column if not exists takeat_barcode text;
alter table public.products add column if not exists item_type text not null default 'product';
alter table public.products add column if not exists parent_product_id text;
alter table public.products add column if not exists inventory_only boolean not null default false;

alter table public.products
  drop constraint if exists products_item_type_check;
alter table public.products
  add constraint products_item_type_check
  check (item_type in ('product', 'subproduct'));

create index if not exists products_takeat_sku_idx
  on public.products (takeat_sku)
  where takeat_sku is not null;
create index if not exists products_takeat_barcode_idx
  on public.products (takeat_barcode)
  where takeat_barcode is not null;
create index if not exists products_parent_product_idx
  on public.products (parent_product_id);

-- 2) Campos e constraint dos pedidos espelho.
alter table public.purchase_orders add column if not exists takeat_nfe_import_id text;
alter table public.purchase_orders add column if not exists regularization_reason_code text;
alter table public.purchase_orders add column if not exists regularization_reason text;
alter table public.purchase_orders add column if not exists order_status text not null default 'active';
alter table public.purchase_orders add column if not exists cancellation_reason text;
alter table public.purchase_orders add column if not exists cancelled_at timestamptz;
alter table public.purchase_orders add column if not exists cancelled_by uuid references auth.users(id) on delete set null;
alter table public.purchase_orders add column if not exists cancelled_by_name_snapshot text;
alter table public.purchase_orders add column if not exists receipt_status text not null default 'not_tracked';

update public.purchase_orders
set order_status = 'active'
where order_status is null or order_status not in ('active', 'cancelled');

update public.purchase_orders
set cancellation_reason = 'Motivo não informado no registro legado'
where order_status = 'cancelled'
  and nullif(btrim(cancellation_reason), '') is null;

alter table public.purchase_orders
  drop constraint if exists purchase_orders_source_check;
alter table public.purchase_orders
  add constraint purchase_orders_source_check
  check (source in ('weekly', 'manual', 'operational', 'regularization'));

alter table public.purchase_orders
  drop constraint if exists purchase_orders_order_status_check;
alter table public.purchase_orders
  add constraint purchase_orders_order_status_check
  check (order_status in ('active', 'cancelled'));

alter table public.purchase_orders
  drop constraint if exists purchase_orders_cancellation_reason_check;
alter table public.purchase_orders
  add constraint purchase_orders_cancellation_reason_check
  check (order_status = 'active' or nullif(btrim(cancellation_reason), '') is not null);

alter table public.purchase_orders
  drop constraint if exists purchase_orders_receipt_status_check;
alter table public.purchase_orders
  add constraint purchase_orders_receipt_status_check
  check (receipt_status in ('pending', 'partially_received', 'received', 'not_tracked'));

create index if not exists purchase_orders_takeat_nfe_idx
  on public.purchase_orders (takeat_nfe_import_id)
  where takeat_nfe_import_id is not null;

-- 3) Snapshot auditável das NF-e recebidas no Takeat.
create table if not exists public.takeat_nfe_imports (
  id text primary key default (gen_random_uuid()::text),
  takeat_nfe_id text not null,
  restaurant_id text not null,
  access_key text not null,
  invoice_number text,
  invoice_series text,
  issued_at timestamptz not null,
  received_at timestamptz,
  supplier_name text not null,
  supplier_document text,
  supplier_id text references public.suppliers(id) on delete set null,
  total_amount numeric(14,2) not null default 0,
  status text not null default 'pending_review'
    check (status in ('pending_review', 'regularization_pending', 'posted', 'regularized', 'ignored')),
  resolution_type text
    check (resolution_type is null or resolution_type in ('purchase_order', 'regularization')),
  purchase_order_id text references public.purchase_orders(id) on delete set null,
  regularization_reason_code text,
  regularization_reason text,
  buyer_id uuid references auth.users(id) on delete set null,
  buyer_name_snapshot text,
  lines_json jsonb not null default '[]'::jsonb,
  imported_at timestamptz not null default now(),
  imported_by uuid references auth.users(id) on delete set null,
  details_fetched_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, access_key)
);

create index if not exists takeat_nfe_imports_status_idx
  on public.takeat_nfe_imports (status, issued_at desc);
create index if not exists takeat_nfe_imports_takeat_id_idx
  on public.takeat_nfe_imports (restaurant_id, takeat_nfe_id);

-- 4) Grants e RLS.
grant usage on schema public to authenticated;
grant select, insert, update on public.products to authenticated;
grant select, insert, update, delete on public.purchase_orders to authenticated;
grant select, insert, update, delete on public.purchase_order_items to authenticated;
grant select, insert, update on public.takeat_nfe_imports to authenticated;

alter table public.takeat_nfe_imports enable row level security;

drop policy if exists takeat_nfe_imports_select_authenticated on public.takeat_nfe_imports;
create policy takeat_nfe_imports_select_authenticated
  on public.takeat_nfe_imports for select to authenticated
  using (true);

drop policy if exists takeat_nfe_imports_write_operational on public.takeat_nfe_imports;
create policy takeat_nfe_imports_write_operational
  on public.takeat_nfe_imports for insert to authenticated
  with check ((select public.is_manager_or_admin()));

drop policy if exists takeat_nfe_imports_update_operational on public.takeat_nfe_imports;
create policy takeat_nfe_imports_update_operational
  on public.takeat_nfe_imports for update to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

commit;

notify pgrst, 'reload schema';

-- Verificação rápida pós-execução.
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'products' and column_name in ('takeat_sku', 'takeat_barcode', 'item_type', 'parent_product_id', 'inventory_only'))
    or (table_name = 'purchase_orders' and column_name in ('source', 'takeat_nfe_import_id', 'regularization_reason_code', 'regularization_reason', 'order_status', 'receipt_status'))
    or table_name = 'takeat_nfe_imports'
  )
order by table_name, ordinal_position;
