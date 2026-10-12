-- Gestor de Compras Kantine — documento fiscal de fornecedores (Takeat)
-- Execute uma vez no Supabase Dashboard > SQL Editor.
-- A migração preserva registros existentes; não cria nem remove fornecedores.

alter table public.suppliers
  add column if not exists tax_document text;

create index if not exists suppliers_tax_document_digits_idx
  on public.suppliers ((regexp_replace(coalesce(tax_document, ''), '[^0-9]', '', 'g')))
  where tax_document is not null;

comment on column public.suppliers.tax_document is
  'CNPJ/CPF informado no cadastro ou importado de NF-e Takeat; usado para vinculação fiscal de fornecedor.';
