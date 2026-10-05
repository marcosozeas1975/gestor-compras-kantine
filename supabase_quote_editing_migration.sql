-- ============================================================
-- Gestor de Compras Kantine — edição completa de cotações
-- ============================================================
-- Execute no Supabase SQL Editor uma única vez.
-- A alteração é compatível com os registros de cotação existentes.

alter table public.quote_request_items
  add column if not exists unit_price numeric(14,4);

comment on column public.quote_request_items.unit_price is
  'Preço unitário opcional editado na cotação antes da geração do pedido';
