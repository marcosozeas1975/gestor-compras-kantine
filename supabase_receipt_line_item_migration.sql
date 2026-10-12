-- Gestor de Compras Kantine — recebimento por linha e entregas parciais
-- Migração idempotente e não destrutiva. Execute no Supabase SQL Editor.
-- Permite receber separadamente o mesmo produto quando ele aparece em mais
-- de uma linha do pedido, inclusive com preço unitário diferente, e permite
-- registrar mais de um evento de recebimento para o mesmo pedido.

-- Versões antigas limitavam a um único recebimento por pedido. Essa regra
-- conflita com recebimentos parciais; removê-la preserva todos os registros.
alter table public.purchase_receipts
  drop constraint if exists purchase_receipts_purchase_order_id_key;
alter table public.purchase_receipts
  drop constraint if exists purchase_receipts_order_unique;

alter table public.purchase_receipt_items
  add column if not exists purchase_order_item_id text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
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

-- Remove a regra antiga que só aceitava uma linha por produto em cada recebimento.
alter table public.purchase_receipt_items
  drop constraint if exists purchase_receipt_items_receipt_id_product_id_key;

create index if not exists purchase_receipt_items_order_item_idx
  on public.purchase_receipt_items (purchase_order_item_id);

-- Verificação: deve retornar purchase_order_item_id como coluna existente.
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'purchase_receipt_items'
  and column_name = 'purchase_order_item_id';

-- Atualiza o cache do PostgREST para que o app reconheça a coluna imediatamente.
notify pgrst, 'reload schema';

-- Verificação: não deve retornar uma constraint UNIQUE que inclua purchase_order_id.
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.purchase_receipts'::regclass
  and contype = 'u'
  and pg_get_constraintdef(oid) ilike '%purchase_order_id%';
