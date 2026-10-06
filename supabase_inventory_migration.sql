-- ============================================================
-- Gestor de Compras Kantine — módulo de estoque
-- ============================================================
-- Execute depois de supabase_setup.sql e das migrações colaborativas.
-- Idempotente: não apaga dados existentes.
--
-- Regra operacional:
--   1. Compra registrada não abastece o estoque automaticamente.
--   2. Somente public.purchase_receipts confirmado gera entradas.
--   3. Baixas manuais e ajustes de inventário geram movimentações
--      auditáveis em public.inventory_movements.
-- ============================================================

create table if not exists public.purchase_receipts (
  id text primary key default (gen_random_uuid()::text),
  purchase_order_id text not null unique references public.purchase_orders(id) on delete restrict,
  received_date date not null default current_date,
  received_at timestamptz not null default now(),
  confirmed_by uuid references auth.users(id) on delete set null,
  confirmed_by_name_snapshot text,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists purchase_receipts_received_date_idx
  on public.purchase_receipts (received_date desc);
create index if not exists purchase_receipts_order_idx
  on public.purchase_receipts (purchase_order_id);

create table if not exists public.purchase_receipt_items (
  id text primary key default (gen_random_uuid()::text),
  receipt_id text not null references public.purchase_receipts(id) on delete cascade,
  product_id text not null references public.products(id) on delete restrict,
  product_name_snapshot text not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  quantity_ordered numeric(14,3) not null default 0 check (quantity_ordered >= 0),
  quantity_received numeric(14,3) not null default 0 check (quantity_received >= 0),
  ordered_unit_price numeric(14,4),
  received_unit_price numeric(14,4),
  notes text,
  unique (receipt_id, product_id)
);

create index if not exists purchase_receipt_items_product_idx
  on public.purchase_receipt_items (product_id);

create table if not exists public.inventory_movements (
  id text primary key default (gen_random_uuid()::text),
  product_id text not null references public.products(id) on delete restrict,
  product_name_snapshot text not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  movement_type text not null
    check (movement_type in ('purchase_receipt', 'manual_issue', 'inventory_adjustment')),
  quantity_delta numeric(14,3) not null check (quantity_delta <> 0),
  unit_cost numeric(14,4),
  movement_date date not null default current_date,
  reference_id text,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_by_name_snapshot text,
  created_at timestamptz not null default now()
);

create index if not exists inventory_movements_product_date_idx
  on public.inventory_movements (product_id, movement_date desc, created_at desc);
create index if not exists inventory_movements_reference_idx
  on public.inventory_movements (reference_id);

create table if not exists public.inventory_counts (
  id text primary key default (gen_random_uuid()::text),
  counted_date date not null default current_date,
  counted_at timestamptz not null default now(),
  counted_by uuid references auth.users(id) on delete set null,
  counted_by_name_snapshot text,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists inventory_counts_date_idx
  on public.inventory_counts (counted_date desc, counted_at desc);

create table if not exists public.inventory_count_items (
  id text primary key default (gen_random_uuid()::text),
  inventory_count_id text not null references public.inventory_counts(id) on delete cascade,
  product_id text not null references public.products(id) on delete restrict,
  product_name_snapshot text not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  system_quantity numeric(14,3) not null default 0,
  counted_quantity numeric(14,3) not null default 0 check (counted_quantity >= 0),
  adjustment_quantity numeric(14,3) not null default 0,
  notes text,
  unique (inventory_count_id, product_id)
);

create index if not exists inventory_count_items_product_idx
  on public.inventory_count_items (product_id);

-- RLS e grants: qualquer usuário operacional autenticado
-- (admin, manager ou coordinator) pode confirmar, baixar e inventariar.
grant select, insert, update, delete on public.purchase_receipts to authenticated;
grant select, insert, update, delete on public.purchase_receipt_items to authenticated;
grant select, insert, update, delete on public.inventory_movements to authenticated;
grant select, insert, update, delete on public.inventory_counts to authenticated;
grant select, insert, update, delete on public.inventory_count_items to authenticated;

alter table public.purchase_receipts enable row level security;
alter table public.purchase_receipt_items enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.inventory_counts enable row level security;
alter table public.inventory_count_items enable row level security;

-- A linha abaixo é propositalmente escrita sem depender de uma coluna
-- "role" no JWT; a função consulta public.profiles.
drop policy if exists purchase_receipts_select_authenticated on public.purchase_receipts;
create policy purchase_receipts_select_authenticated
  on public.purchase_receipts for select to authenticated
  using (true);

drop policy if exists purchase_receipts_write_operational on public.purchase_receipts;
create policy purchase_receipts_write_operational
  on public.purchase_receipts for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists purchase_receipt_items_select_authenticated on public.purchase_receipt_items;
create policy purchase_receipt_items_select_authenticated
  on public.purchase_receipt_items for select to authenticated
  using (true);

drop policy if exists purchase_receipt_items_write_operational on public.purchase_receipt_items;
create policy purchase_receipt_items_write_operational
  on public.purchase_receipt_items for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists inventory_movements_select_authenticated on public.inventory_movements;
create policy inventory_movements_select_authenticated
  on public.inventory_movements for select to authenticated
  using (true);

drop policy if exists inventory_movements_write_operational on public.inventory_movements;
create policy inventory_movements_write_operational
  on public.inventory_movements for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists inventory_counts_select_authenticated on public.inventory_counts;
create policy inventory_counts_select_authenticated
  on public.inventory_counts for select to authenticated
  using (true);

drop policy if exists inventory_counts_write_operational on public.inventory_counts;
create policy inventory_counts_write_operational
  on public.inventory_counts for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

drop policy if exists inventory_count_items_select_authenticated on public.inventory_count_items;
create policy inventory_count_items_select_authenticated
  on public.inventory_count_items for select to authenticated
  using (true);

drop policy if exists inventory_count_items_write_operational on public.inventory_count_items;
create policy inventory_count_items_write_operational
  on public.inventory_count_items for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

-- Verificação rápida:
-- select table_name from information_schema.tables
-- where table_schema = 'public'
--   and table_name in ('purchase_receipts','purchase_receipt_items','inventory_movements','inventory_counts','inventory_count_items')
-- order by table_name;
-- select movement_type, count(*) from public.inventory_movements group by movement_type order by movement_type;
