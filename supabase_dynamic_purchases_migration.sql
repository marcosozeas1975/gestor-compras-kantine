-- Gestor de Compras Kantine — lista dinâmica e tela mestre de compras
-- Execute depois de supabase_setup.sql e das migrações colaborativas anteriores.

-- Compras abertas a partir da lista dinâmica deixam de ser classificadas como
-- compras semanais, preservando os registros antigos com source = 'weekly'.
alter table public.purchase_orders
  drop constraint if exists purchase_orders_source_check;
alter table public.purchase_orders
  add constraint purchase_orders_source_check
  check (source in ('weekly', 'manual', 'operational'));

-- Data em que a necessidade entrou na lista de pendências.
alter table public.weekly_demand_items
  add column if not exists requested_at timestamptz not null default now();

create index if not exists weekly_demand_items_requested_at_idx
  on public.weekly_demand_items (requested_at desc);

-- Conferência opcional:
-- select id, product_id, requested_at from public.weekly_demand_items order by requested_at desc;
-- select source, count(*) from public.purchase_orders group by source order by source;
