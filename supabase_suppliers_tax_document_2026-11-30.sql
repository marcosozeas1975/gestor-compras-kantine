-- Gestor de Compras Kantine — coluna de CNPJ/CPF em suppliers (aplicada em 2026-11-30).
-- O banco em produção não tinha esta coluna: o app tentava gravá-la (HTTP 400)
-- e caía no modo legado, então os CNPJs nunca eram salvos no Supabase.
alter table public.suppliers
  add column if not exists tax_document text;

create index if not exists suppliers_tax_document_digits_idx
  on public.suppliers ((regexp_replace(coalesce(tax_document, ''), '[^0-9]', '', 'g')))
  where tax_document is not null;
