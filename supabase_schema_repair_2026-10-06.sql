-- ============================================================
-- Gestor de Compras Kantine — reparo do schema colaborativo
-- ============================================================
-- Diagnóstico: weekly_demand_items está parcialmente migrada.
-- O app atual envia requested_at e buyer_name_snapshot, mas o banco
-- remoto ainda não possui essas colunas.
--
-- Execute o arquivo inteiro no Supabase Dashboard > SQL Editor.
-- É idempotente e não apaga dados.
-- ============================================================

begin;

do $$
begin
  if to_regclass('public.weekly_demand_items') is null then
    raise exception 'A tabela public.weekly_demand_items não existe. Execute primeiro supabase_setup.sql.';
  end if;
end
$$;

-- Colunas usadas pela demanda colaborativa, negociação e auditoria.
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

-- Garante que o usuário autenticado possa consultar e gravar a demanda.
grant select, insert, update, delete
  on table public.weekly_demand_items to authenticated;

alter table public.weekly_demand_items enable row level security;

drop policy if exists weekly_demand_items_all_manager_or_admin on public.weekly_demand_items;
create policy weekly_demand_items_all_manager_or_admin
  on public.weekly_demand_items for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));

commit;

-- Solicita ao PostgREST a atualização do cache de schema.
notify pgrst, 'reload schema';

-- Verificação obrigatória após a execução.
select
  table_name,
  column_name,
  data_type,
  is_nullable,
  column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'weekly_demand_items'
  and column_name in (
    'supplier_id',
    'current_price',
    'requested_at',
    'buyer_id',
    'buyer_name_snapshot',
    'requester_id',
    'requester_name_snapshot',
    'notes',
    'sort_order'
  )
order by column_name;

select
  count(*) as total_weekly_demand_items,
  count(*) filter (where requested_at is null) as requested_at_null,
  count(*) filter (where buyer_name_snapshot is not null) as with_buyer_name,
  count(*) filter (where requester_name_snapshot is not null) as with_requester_name
from public.weekly_demand_items;

select receipt_status, count(*) as total
from public.purchase_orders
 group by receipt_status
 order by receipt_status;
