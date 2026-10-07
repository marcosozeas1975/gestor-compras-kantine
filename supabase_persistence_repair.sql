-- ============================================================
-- Gestor de Compras Kantine — reparo de persistência operacional
-- ============================================================
-- Execute no Supabase Dashboard > SQL Editor, por inteiro.
--
-- Diagnóstico coberto por este reparo:
--   - purchase_receipts/inventory_movements existem, mas
--     purchase_orders.receipt_status ainda não existe;
--   - a cotação convertida precisa aceitar status = converted;
--   - usuários gerente/coordenador precisam poder gravar pedidos.
--
-- Idempotente: não apaga pedidos, cotações ou recebimentos.
-- ============================================================

begin;

do $$
begin
  if to_regclass('public.purchase_orders') is null then
    raise exception 'A tabela public.purchase_orders não existe. Execute primeiro supabase_setup.sql.';
  end if;
  if to_regclass('public.quote_requests') is null then
    raise exception 'A tabela public.quote_requests não existe. Execute primeiro supabase_quote_flow_repair.sql.';
  end if;
end
$$;

-- 1) Marcador obrigatório para distinguir pedidos novos do histórico antigo.
alter table public.purchase_orders
  add column if not exists receipt_status text not null default 'not_tracked';

alter table public.purchase_orders
  drop constraint if exists purchase_orders_receipt_status_check;
alter table public.purchase_orders
  add constraint purchase_orders_receipt_status_check
  check (receipt_status in ('pending', 'partially_received', 'received', 'not_tracked'));

-- Um pedido que já possui recebimento confirmado deve continuar recebido.
-- Os demais registros antigos permanecem fora do controle de recebimento.
do $$
begin
  if to_regclass('public.purchase_receipts') is not null
     and to_regclass('public.purchase_receipt_items') is not null
     and to_regclass('public.purchase_order_items') is not null then
    update public.purchase_orders o
    set receipt_status = case
      when exists (
        select 1 from public.purchase_receipt_items ri
        join public.purchase_receipts r on r.id = ri.receipt_id
        where r.purchase_order_id = o.id
        group by ri.product_id
        having sum(ri.quantity_received) > 0
          and sum(ri.quantity_received) < coalesce((
            select oi.quantity_bought from public.purchase_order_items oi
            where oi.purchase_order_id = o.id and oi.product_id = ri.product_id
            limit 1
          ), 0)
      ) then 'partially_received'
      else 'received'
    end
    where exists (
      select 1
      from public.purchase_receipts r
      where r.purchase_order_id = o.id
    );
  end if;
end
$$;

update public.purchase_orders
set receipt_status = 'not_tracked'
where receipt_status is null;

create index if not exists purchase_orders_receipt_status_idx
  on public.purchase_orders (receipt_status, order_date desc);

-- 2) A conversão da cotação precisa ser persistível.
alter table public.quote_requests
  drop constraint if exists quote_requests_status_check;
alter table public.quote_requests
  add constraint quote_requests_status_check
  check (status in ('sent', 'awaiting_response', 'responded', 'converted'));

alter table public.quote_requests
  add column if not exists converted_purchase_order_id text;

-- 3) Completa a tabela da demanda colaborativa.
-- Sem requested_at ou buyer_name_snapshot o snapshot atual do app retorna 400.
do $$
begin
  if to_regclass('public.weekly_demand_items') is null then
    raise exception 'A tabela public.weekly_demand_items não existe. Execute primeiro supabase_setup.sql.';
  end if;
end
$$;

alter table public.weekly_demand_items
  add column if not exists supplier_id text references public.suppliers(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists current_price numeric(14,2);
alter table public.weekly_demand_items
  add column if not exists requested_at timestamptz not null default now();
alter table public.weekly_demand_items
  add column if not exists buyer_id uuid references public.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists buyer_name_snapshot text;
alter table public.weekly_demand_items
  add column if not exists requester_id uuid references public.users(id) on delete set null;
alter table public.weekly_demand_items
  add column if not exists requester_name_snapshot text;
alter table public.weekly_demand_items
  add column if not exists notes text;
alter table public.weekly_demand_items
  add column if not exists sort_order integer not null default 0;

create index if not exists weekly_demand_items_demand_idx
  on public.weekly_demand_items (demand_id, sort_order);

-- 4) As tabelas de pedidos já existentes devem aceitar a operação colaborativa.
grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.purchase_orders to authenticated;
grant select, insert, update, delete on table public.purchase_order_items to authenticated;
grant select, insert, update, delete on table public.quote_requests to authenticated;
grant select, insert, update, delete on table public.quote_request_items to authenticated;
grant select, insert, update, delete on table public.weekly_demand_items to authenticated;

alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
alter table public.quote_requests enable row level security;
alter table public.quote_request_items enable row level security;
alter table public.weekly_demand_items enable row level security;

drop policy if exists purchase_orders_select_authenticated on public.purchase_orders;
create policy purchase_orders_select_authenticated
  on public.purchase_orders for select to authenticated
  using (true);

drop policy if exists purchase_orders_write_admin on public.purchase_orders;
drop policy if exists purchase_orders_write_manager_or_admin on public.purchase_orders;
create policy purchase_orders_write_manager_or_admin
  on public.purchase_orders for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists purchase_order_items_select_authenticated on public.purchase_order_items;
create policy purchase_order_items_select_authenticated
  on public.purchase_order_items for select to authenticated
  using (true);

drop policy if exists purchase_order_items_write_admin on public.purchase_order_items;
drop policy if exists purchase_order_items_write_manager_or_admin on public.purchase_order_items;
create policy purchase_order_items_write_manager_or_admin
  on public.purchase_order_items for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists quote_requests_select_authenticated on public.quote_requests;
create policy quote_requests_select_authenticated
  on public.quote_requests for select to authenticated
  using (true);

drop policy if exists quote_requests_write_admin on public.quote_requests;
drop policy if exists quote_requests_write_manager_or_admin on public.quote_requests;
create policy quote_requests_write_manager_or_admin
  on public.quote_requests for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists quote_request_items_select_authenticated on public.quote_request_items;
create policy quote_request_items_select_authenticated
  on public.quote_request_items for select to authenticated
  using (true);

drop policy if exists quote_request_items_write_admin on public.quote_request_items;
drop policy if exists quote_request_items_write_manager_or_admin on public.quote_request_items;
create policy quote_request_items_write_manager_or_admin
  on public.quote_request_items for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

drop policy if exists weekly_demand_items_all_manager_or_admin on public.weekly_demand_items;
create policy weekly_demand_items_all_manager_or_admin
  on public.weekly_demand_items for all to authenticated
  using (public.is_manager_or_admin())
  with check (public.is_manager_or_admin());

commit;

notify pgrst, 'reload schema';

-- Verificação pós-execução:
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'purchase_orders' and column_name = 'receipt_status')
    or (table_name = 'quote_requests' and column_name in ('status', 'converted_purchase_order_id'))
    or (table_name = 'weekly_demand_items' and column_name in ('requested_at', 'buyer_name_snapshot'))
  )
order by table_name, column_name;

select receipt_status, count(*) as total
from public.purchase_orders
group by receipt_status
order by receipt_status;
