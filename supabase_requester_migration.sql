-- ============================================================
-- Gestor de Compras Kantine — requisitante x comprador
-- ============================================================
-- Execute no Supabase SQL Editor depois de:
--   1) supabase_setup.sql
--   2) supabase_users_migration.sql
--   3) supabase_collaboration_migration.sql
--
-- Requisitante é uma identidade operacional registrada por item:
-- qualquer usuário operacional pode marcar a demanda e também comprar.
-- Não cria um novo nível de permissão nem altera as políticas de acesso.
-- Registros antigos permanecem válidos e ficam como não informado.
-- ============================================================

alter table public.weekly_demand_items
  add column if not exists requester_id uuid references public.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists requester_name_snapshot text;
alter table public.weekly_demand_items
  add column if not exists buyer_id uuid references public.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists buyer_name_snapshot text;

alter table public.purchase_order_items
  add column if not exists requester_id uuid references public.users(id) on delete set null;
alter table public.purchase_order_items
  add column if not exists requester_name_snapshot text;

alter table public.purchase_history
  add column if not exists requester_id uuid references public.users(id) on delete set null;
alter table public.purchase_history
  add column if not exists requester_name_snapshot text;
alter table public.purchase_history
  add column if not exists buyer_id uuid references public.users(id) on delete set null;
alter table public.purchase_history
  add column if not exists buyer_name_snapshot text;

create index if not exists weekly_demand_items_requester_idx
  on public.weekly_demand_items (requester_id);
create index if not exists purchase_order_items_requester_idx
  on public.purchase_order_items (requester_id);
create index if not exists purchase_order_items_buyer_idx
  on public.purchase_order_items (buyer_id);
create index if not exists purchase_history_requester_idx
  on public.purchase_history (requester_id);
create index if not exists purchase_history_buyer_idx
  on public.purchase_history (buyer_id);

-- As políticas já criadas para weekly_demand_items, purchase_order_items
-- e purchase_history continuam válidas para admin, manager e coordinator.
-- Conferência:
-- select table_name, column_name
-- from information_schema.columns
-- where table_schema = 'public'
--   and table_name in ('weekly_demand_items', 'purchase_order_items', 'purchase_history')
--   and column_name in ('requester_id', 'requester_name_snapshot', 'buyer_id', 'buyer_name_snapshot')
-- order by table_name, column_name;
