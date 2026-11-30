-- Gestor de Compras Kantine — conversões de unidade preenchidas na cotação.
-- Fornecedor + produto do gestor → unidade de venda, fator para o estoque e insumo
-- da Takeat. Quando a NF chega, a aba Lançamentos NF usa estes dados para sugerir
-- a regra de cada item (que então passa a ser ligada ao código do item na NF).
create table if not exists public.supplier_product_conversions (
  supplier_id text not null references public.suppliers(id) on delete cascade,
  restaurant_id text not null default '40695',
  product_id text not null references public.products(id) on delete cascade,
  supplier_unit text,
  conversion_factor numeric(14,6) not null default 1 check (conversion_factor > 0),
  takeat_input_name text,
  takeat_unit text,
  updated_by uuid references auth.users(id) on delete set null,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  primary key (supplier_id, restaurant_id, product_id)
);

alter table public.supplier_product_conversions enable row level security;
grant select, insert, update, delete on public.supplier_product_conversions to authenticated;

drop policy if exists supplier_product_conversions_select_authenticated on public.supplier_product_conversions;
create policy supplier_product_conversions_select_authenticated on public.supplier_product_conversions
  for select to authenticated using (true);
drop policy if exists supplier_product_conversions_write_manager_or_admin on public.supplier_product_conversions;
create policy supplier_product_conversions_write_manager_or_admin on public.supplier_product_conversions
  for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));
