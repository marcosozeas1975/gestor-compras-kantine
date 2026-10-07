-- ============================================================
-- Gestor de Compras Kantine — persistência de pedidos por demanda
-- ============================================================
-- Execute no Supabase Dashboard > SQL Editor.
-- Não apaga dados. Pode ser executado mais de uma vez.
-- O pedido operacional não depende de weekly_demands, mas a tabela
-- legada purchase_orders ainda possui week_label obrigatório.

begin;

do $$
begin
  if to_regclass('public.purchase_orders') is null then
    raise exception 'A tabela public.purchase_orders não existe. Execute primeiro supabase_setup.sql.';
  end if;
end
$$;

-- Compatibilidade com o modelo antigo: pedidos por demanda não usam semana.
alter table public.purchase_orders
  alter column week_label set default '';

-- Garante que a fonte operacional possa ser gravada.
alter table public.purchase_orders
  drop constraint if exists purchase_orders_source_check;
alter table public.purchase_orders
  add constraint purchase_orders_source_check
  check (source in ('weekly', 'manual', 'operational'));

-- O módulo de estoque usa este status para diferenciar pedidos novos.
alter table public.purchase_orders
  add column if not exists receipt_status text not null default 'not_tracked';
alter table public.purchase_orders
  drop constraint if exists purchase_orders_receipt_status_check;
alter table public.purchase_orders
  add constraint purchase_orders_receipt_status_check
  check (receipt_status in ('pending', 'partially_received', 'received', 'not_tracked'));

-- Compras operacionais precisam ser graváveis pelos perfis de operação.
grant select, insert, update, delete
  on table public.purchase_orders, public.purchase_order_items
  to authenticated;

alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;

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

commit;
notify pgrst, 'reload schema';

select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'purchase_orders'
  and column_name in ('week_label', 'source', 'receipt_status')
order by ordinal_position;
