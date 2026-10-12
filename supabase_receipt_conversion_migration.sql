-- Gestor de Compras Kantine — conferência de recebimento com unidade e produto alternativos
-- Migração idempotente. Execute no SQL Editor do Supabase antes de confirmar recebimentos com a nova tela.
-- O produto do pedido (order_product_id / order_quantity_received) controla a baixa da pendência.
-- O produto e quantidade de estoque (product_id / stock_quantity_received / stock_unit)
-- controlam o item realmente abastecido. Campos originais da conferência são mantidos para auditoria.

alter table public.purchase_receipt_items
  add column if not exists order_product_id text,
  add column if not exists order_quantity_received numeric(14,6),
  add column if not exists order_conversion_factor numeric(14,8),
  add column if not exists stock_quantity_received numeric(14,6),
  add column if not exists stock_unit text,
  add column if not exists stock_conversion_factor numeric(14,8),
  add column if not exists received_stock_unit_price numeric(14,6),
  add column if not exists received_line_total numeric(14,6);

update public.purchase_receipt_items
set order_product_id = coalesce(order_product_id, product_id),
    order_quantity_received = coalesce(order_quantity_received, quantity_received),
    order_conversion_factor = coalesce(order_conversion_factor, 1),
    stock_quantity_received = coalesce(stock_quantity_received, quantity_received),
    stock_unit = coalesce(stock_unit, unit),
    stock_conversion_factor = coalesce(stock_conversion_factor, 1),
    received_stock_unit_price = coalesce(received_stock_unit_price, received_unit_price),
    received_line_total = coalesce(received_line_total, quantity_received * received_unit_price)
where order_product_id is null
   or order_quantity_received is null
   or order_conversion_factor is null
   or stock_quantity_received is null
   or stock_unit is null
   or stock_conversion_factor is null
   or (received_stock_unit_price is null and received_unit_price is not null)
   or (received_line_total is null and received_unit_price is not null);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.purchase_receipt_items'::regclass
      and conname = 'purchase_receipt_items_order_product_id_fkey'
  ) then
    alter table public.purchase_receipt_items
      add constraint purchase_receipt_items_order_product_id_fkey
      foreign key (order_product_id)
      references public.products(id)
      on delete restrict;
  end if;
end $$;

alter table public.purchase_receipt_items
  drop constraint if exists purchase_receipt_items_stock_unit_check;
alter table public.purchase_receipt_items
  add constraint purchase_receipt_items_stock_unit_check
  check (stock_unit is null or stock_unit in ('UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ'));

alter table public.purchase_receipt_items
  drop constraint if exists purchase_receipt_items_order_conversion_factor_check;
alter table public.purchase_receipt_items
  add constraint purchase_receipt_items_order_conversion_factor_check
  check (order_conversion_factor is null or order_conversion_factor > 0);

alter table public.purchase_receipt_items
  drop constraint if exists purchase_receipt_items_stock_conversion_factor_check;
alter table public.purchase_receipt_items
  add constraint purchase_receipt_items_stock_conversion_factor_check
  check (stock_conversion_factor is null or stock_conversion_factor > 0);

create index if not exists purchase_receipt_items_order_product_idx
  on public.purchase_receipt_items (order_product_id);

notify pgrst, 'reload schema';

-- Verificação: devem aparecer as colunas adicionadas nesta migração.
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'purchase_receipt_items'
  and column_name in (
    'order_product_id', 'order_quantity_received', 'order_conversion_factor',
    'stock_quantity_received', 'stock_unit', 'stock_conversion_factor',
    'received_stock_unit_price', 'received_line_total'
  )
order by column_name;
