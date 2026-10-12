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
--   4. Produtos de estoque podem ser classificados como produto ou subproduto.
-- ============================================================

-- ------------------------------------------------------------
-- Catálogo de itens do estoque
-- ------------------------------------------------------------
alter table public.products
  add column if not exists item_type text not null default 'product';
alter table public.products
  add column if not exists parent_product_id text references public.products(id) on delete set null;
alter table public.products
  add column if not exists inventory_only boolean not null default false;
alter table public.products
  drop constraint if exists products_item_type_check;
alter table public.products
  add constraint products_item_type_check
  check (item_type in ('product', 'subproduct'));
create index if not exists products_parent_product_idx
  on public.products (parent_product_id);

create table if not exists public.purchase_receipts (
  id text primary key default (gen_random_uuid()::text),
  purchase_order_id text not null references public.purchase_orders(id) on delete restrict,
  received_date date not null default current_date,
  received_at timestamptz not null default now(),
  confirmed_by uuid references auth.users(id) on delete set null,
  confirmed_by_name_snapshot text,
  notes text,
  created_at timestamptz not null default now()
);

-- Um mesmo pedido pode chegar em mais de uma entrega. A restrição antiga de
-- um recebimento por pedido é removida sem apagar os registros existentes.
alter table public.purchase_receipts
  drop constraint if exists purchase_receipts_purchase_order_id_key;
alter table public.purchase_receipts
  drop constraint if exists purchase_receipts_order_unique;

-- Um pedido antigo não pode virar recebimento pendente apenas porque a tabela
-- de estoque foi criada. Pedidos novos são marcados pelo app como pending;
-- pedidos que já possuem recebimentos são recalculados como parcialmente
-- recebidos ou recebidos; o restante permanece preservado como histórico,
-- mas fora do fluxo de conferência.
alter table public.purchase_orders
  add column if not exists receipt_status text not null default 'not_tracked';

alter table public.purchase_orders
  drop constraint if exists purchase_orders_receipt_status_check;
alter table public.purchase_orders
  add constraint purchase_orders_receipt_status_check
  check (receipt_status in ('pending', 'partially_received', 'received', 'not_tracked'));

create index if not exists purchase_orders_receipt_status_idx
  on public.purchase_orders (receipt_status, order_date desc);

create index if not exists purchase_receipts_received_date_idx
  on public.purchase_receipts (received_date desc);
create index if not exists purchase_receipts_order_idx
  on public.purchase_receipts (purchase_order_id);

create table if not exists public.purchase_receipt_items (
  id text primary key default (gen_random_uuid()::text),
  receipt_id text not null references public.purchase_receipts(id) on delete cascade,
  purchase_order_item_id text references public.purchase_order_items(id) on delete set null,
  product_id text not null references public.products(id) on delete restrict,
  product_name_snapshot text not null,
  unit text not null default 'UN'
    check (unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ')),
  quantity_ordered numeric(14,3) not null default 0 check (quantity_ordered >= 0),
  quantity_received numeric(14,3) not null default 0 check (quantity_received >= 0),
  ordered_unit_price numeric(14,4),
  received_unit_price numeric(14,4),
  notes text
);

alter table public.purchase_receipt_items
  add column if not exists purchase_order_item_id text references public.purchase_order_items(id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.purchase_receipt_items'::regclass
      and conname = 'purchase_receipt_items_purchase_order_item_id_fkey'
  ) then
    alter table public.purchase_receipt_items
      add constraint purchase_receipt_items_purchase_order_item_id_fkey
      foreign key (purchase_order_item_id)
      references public.purchase_order_items(id)
      on delete set null;
  end if;
end $$;

-- Versões iniciais só permitiam uma linha por produto em cada recebimento.
-- Remover essa unicidade permite registrar linhas distintas do mesmo produto.
alter table public.purchase_receipt_items
  drop constraint if exists purchase_receipt_items_receipt_id_product_id_key;
create index if not exists purchase_receipt_items_order_item_idx
  on public.purchase_receipt_items (purchase_order_item_id);

create index if not exists purchase_receipt_items_product_idx
  on public.purchase_receipt_items (product_id);

-- Recalcula o status legado a partir do total recebido por item.
update public.purchase_orders o
set receipt_status = case
  when exists (
    select 1
    from public.purchase_order_items oi
    where oi.purchase_order_id = o.id
      and coalesce((
        select sum(ri.quantity_received)
        from public.purchase_receipt_items ri
        join public.purchase_receipts r on r.id = ri.receipt_id
        where r.purchase_order_id = o.id
          and ri.product_id = oi.product_id
      ), 0) < oi.quantity_bought
      and exists (select 1 from public.purchase_receipts r where r.purchase_order_id = o.id)
  ) then 'partially_received'
  when exists (select 1 from public.purchase_receipts r where r.purchase_order_id = o.id) then 'received'
  else o.receipt_status
end;

update public.purchase_orders
set receipt_status = 'not_tracked'
where receipt_status not in ('pending', 'partially_received', 'received');

create or replace function public.validate_purchase_receipt_order()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  order_receipt_status text;
begin
  select receipt_status into order_receipt_status
  from public.purchase_orders
  where id = new.purchase_order_id;

  if order_receipt_status is null or order_receipt_status not in ('pending', 'partially_received', 'received') then
    raise exception 'Somente pedidos de compra rastreados podem receber confirmação de recebimento';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_purchase_receipt_order_trigger on public.purchase_receipts;
create trigger validate_purchase_receipt_order_trigger
  before insert or update on public.purchase_receipts
  for each row execute procedure public.validate_purchase_receipt_order();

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
  destination text,
  reason text,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_by_name_snapshot text,
  created_at timestamptz not null default now()
);

alter table public.inventory_movements
  add column if not exists destination text;
alter table public.inventory_movements
  add column if not exists reason text;

create index if not exists inventory_movements_product_date_idx
  on public.inventory_movements (product_id, movement_date desc, created_at desc);
create index if not exists inventory_movements_reference_idx
  on public.inventory_movements (reference_id);
create index if not exists inventory_movements_destination_idx
  on public.inventory_movements (destination);

create or replace function public.validate_purchase_receipt_movement()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.movement_type = 'purchase_receipt'
     and (new.reference_id is null or not exists (
       select 1 from public.purchase_receipts r where r.id = new.reference_id
     )) then
    raise exception 'Entrada de compra deve apontar para um recebimento confirmado';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_purchase_receipt_movement_trigger on public.inventory_movements;
create trigger validate_purchase_receipt_movement_trigger
  before insert or update on public.inventory_movements
  for each row execute procedure public.validate_purchase_receipt_movement();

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
