-- ============================================================
-- Gestor de Compras Kantine — cancelamento auditável de pedidos
-- ============================================================
-- Execute no Supabase Dashboard > SQL Editor, por inteiro.
-- Não apaga pedidos, itens, recebimentos ou históricos.
-- O cancelamento é lógico e exige motivo não vazio.
-- ============================================================

begin;

do $$
begin
  if to_regclass('public.purchase_orders') is null then
    raise exception 'A tabela public.purchase_orders não existe. Execute primeiro supabase_setup.sql.';
  end if;
end
$$;

alter table public.purchase_orders
  add column if not exists order_status text not null default 'active';
alter table public.purchase_orders
  add column if not exists cancellation_reason text;
alter table public.purchase_orders
  add column if not exists cancelled_at timestamptz;
alter table public.purchase_orders
  add column if not exists cancelled_by uuid references auth.users(id) on delete set null;
alter table public.purchase_orders
  add column if not exists cancelled_by_name_snapshot text;

-- Registros antigos continuam ativos. Cancelamentos antigos sem motivo recebem
-- um marcador explícito para não quebrar a integridade nem inventar a razão.
update public.purchase_orders
set order_status = 'active'
where order_status is null
   or order_status not in ('active', 'cancelled');

update public.purchase_orders
set cancellation_reason = 'Motivo não informado no registro legado'
where order_status = 'cancelled'
  and nullif(btrim(cancellation_reason), '') is null;

alter table public.purchase_orders
  drop constraint if exists purchase_orders_order_status_check;
alter table public.purchase_orders
  add constraint purchase_orders_order_status_check
  check (order_status in ('active', 'cancelled'));

alter table public.purchase_orders
  drop constraint if exists purchase_orders_cancellation_reason_check;
alter table public.purchase_orders
  add constraint purchase_orders_cancellation_reason_check
  check (
    order_status = 'active'
    or nullif(btrim(cancellation_reason), '') is not null
  );

create index if not exists purchase_orders_order_status_idx
  on public.purchase_orders (order_status, order_date desc);

-- Os perfis operacionais já usam a policy de escrita de purchase_orders.
-- Estes grants/policies são repetidos de forma idempotente para bases parciais.
grant select, insert, update, delete on table public.purchase_orders to authenticated;
alter table public.purchase_orders enable row level security;

drop policy if exists purchase_orders_write_admin on public.purchase_orders;
drop policy if exists purchase_orders_write_manager_or_admin on public.purchase_orders;
create policy purchase_orders_write_manager_or_admin
  on public.purchase_orders for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

commit;
notify pgrst, 'reload schema';

select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'purchase_orders'
  and column_name in (
    'order_status',
    'cancellation_reason',
    'cancelled_at',
    'cancelled_by',
    'cancelled_by_name_snapshot'
  )
order by ordinal_position;

select order_status, count(*) as total
from public.purchase_orders
group by order_status
order by order_status;
