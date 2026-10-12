-- ============================================================
-- Gestor de Compras Kantine — integração Takeat / NF-e recebidas
-- ============================================================
-- Execute depois de supabase_setup.sql, das migrações colaborativas
-- e da migração de estoque. É idempotente e não apaga dados.
-- A chave/API token da Takeat nunca é armazenada neste banco.
-- ============================================================

-- ------------------------------------------------------------
-- 1) De-para do catálogo Kantine x código/SKU Takeat
-- ------------------------------------------------------------
alter table public.suppliers
  add column if not exists tax_document text;

create index if not exists suppliers_tax_document_digits_idx
  on public.suppliers ((regexp_replace(coalesce(tax_document, ''), '[^0-9]', '', 'g')))
  where tax_document is not null;

alter table public.products
  add column if not exists takeat_sku text;
alter table public.products
  add column if not exists takeat_barcode text;

create index if not exists products_takeat_sku_idx
  on public.products (takeat_sku)
  where takeat_sku is not null;
create index if not exists products_takeat_barcode_idx
  on public.products (takeat_barcode)
  where takeat_barcode is not null;

-- ------------------------------------------------------------
-- 2) Origem e dados auditáveis de pedidos de regularização
-- ------------------------------------------------------------
alter table public.purchase_orders
  add column if not exists takeat_nfe_import_id text;
alter table public.purchase_orders
  add column if not exists regularization_reason_code text;
alter table public.purchase_orders
  add column if not exists regularization_reason text;

alter table public.purchase_orders
  drop constraint if exists purchase_orders_source_check;
alter table public.purchase_orders
  add constraint purchase_orders_source_check
  check (source in ('weekly', 'manual', 'operational', 'regularization'));

create index if not exists purchase_orders_takeat_nfe_idx
  on public.purchase_orders (takeat_nfe_import_id)
  where takeat_nfe_import_id is not null;

-- ------------------------------------------------------------
-- 3) Snapshots das NF-e importadas e estado da conciliação
-- ------------------------------------------------------------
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
create index if not exists takeat_nfe_imports_supplier_idx
  on public.takeat_nfe_imports (supplier_id);

-- ------------------------------------------------------------
-- 4) Grants e RLS: leitura operacional; escrita para os perfis
--    que já podem operar compras/estoque.
-- ------------------------------------------------------------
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

-- Produtos e pedidos já têm policies nas migrações anteriores. Estas
-- concessões apenas garantem que os novos campos participem dos upserts.
grant select, insert, update on public.products to authenticated;
grant select, insert, update on public.purchase_orders to authenticated;

comment on column public.products.takeat_sku is
  'Código do item no Takeat usado no de-para das NF-e; não é credencial.';
comment on column public.products.takeat_barcode is
  'Código de barras comercial/tributável observado na NF-e Takeat.';
comment on table public.takeat_nfe_imports is
  'Snapshot auditável de NF-e recebida no Takeat e sua conciliação no Kantine; nunca armazena tokens.';
