-- ============================================================
-- Verificação pós-migração Takeat / NF-e recebidas
-- ============================================================
-- Execute no Supabase Dashboard > SQL Editor após aplicar
-- supabase_takeat_migration.sql para validar o schema.
-- ============================================================

select
  column_name,
  data_type,
  is_nullable
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'suppliers' and column_name = 'tax_document')
    or
    (table_name = 'products' and column_name in ('takeat_sku', 'takeat_barcode'))
    or (table_name = 'purchase_orders' and column_name in ('source', 'takeat_nfe_import_id', 'regularization_reason_code', 'regularization_reason'))
    or (table_name = 'takeat_nfe_imports')
  )
order by table_name, ordinal_position;

select
  count(*) as total_nfe_imports,
  count(*) filter (where status = 'pending_review') as pending_review,
  count(*) filter (where status = 'regularization_pending') as regularization_pending,
  count(*) filter (where status = 'posted') as posted,
  count(*) filter (where status = 'regularized') as regularized
from public.takeat_nfe_imports;
