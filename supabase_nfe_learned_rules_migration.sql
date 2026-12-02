-- Gestor de Compras Kantine — regras aprendidas com as NFs confirmadas na Takeat (2026-12-01).
-- A Takeat grava no SPED (C170) o insumo e a quantidade de estoque de cada item
-- confirmado; daí sai o fator = qtd no estoque ÷ qtd na NF, por fornecedor + item.
alter table public.takeat_inputs add column if not exists takeat_input_id bigint;
create unique index if not exists takeat_inputs_restaurant_input_id_idx
  on public.takeat_inputs (restaurant_id, takeat_input_id) where takeat_input_id is not null;

alter table public.supplier_item_rules add column if not exists takeat_input_id bigint;
alter table public.supplier_product_conversions add column if not exists takeat_input_id bigint;

create table if not exists public.nfe_learned_rules (
  restaurant_id text not null,
  supplier_document text not null,
  supplier_item_code text not null,
  supplier_name text,
  supplier_item_description text,
  nfe_unit text,
  takeat_input_id bigint,
  conversion_factor numeric(14,6),
  samples integer not null default 0,
  conflicting boolean not null default false,
  alternatives jsonb not null default '[]'::jsonb,
  last_invoice_key text,
  last_seen_at timestamptz,
  learned_at timestamptz not null default now(),
  primary key (restaurant_id, supplier_document, supplier_item_code)
);

alter table public.nfe_learned_rules enable row level security;
grant select, insert, update, delete on public.nfe_learned_rules to authenticated;
drop policy if exists nfe_learned_rules_select_authenticated on public.nfe_learned_rules;
create policy nfe_learned_rules_select_authenticated on public.nfe_learned_rules
  for select to authenticated using (true);
drop policy if exists nfe_learned_rules_write_manager_or_admin on public.nfe_learned_rules;
create policy nfe_learned_rules_write_manager_or_admin on public.nfe_learned_rules
  for all to authenticated
  using ((select public.is_manager_or_admin()))
  with check ((select public.is_manager_or_admin()));
