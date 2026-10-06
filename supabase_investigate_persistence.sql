-- ============================================================
-- Gestor de Compras Kantine — investigação da persistência
-- ============================================================
--
-- OBJETIVO
-- Descobrir por que pedidos de compra e cotações desaparecem após F5.
--
-- SEGURANÇA
-- Este script NÃO altera tabelas permanentes, pedidos, cotações ou estoque.
-- As duas tabelas criadas abaixo são TEMPORÁRIAS e desaparecem ao terminar
-- a sessão do SQL Editor. Não contém INSERT/UPDATE/DELETE em tabelas públicas.
--
-- COMO EXECUTAR
-- 1. Supabase Dashboard > SQL Editor > New query.
-- 2. Cole e execute o arquivo inteiro, sem selecionar apenas um trecho.
-- 3. O resultado terá várias grades. Envie o texto/print de todas elas.
-- 4. Se o SQL Editor mostrar uma grade vazia, envie também a mensagem de erro.
--
-- NÃO envie anon key, service_role ou qualquer senha.
-- ============================================================

-- Tabelas temporárias somente para reunir resultados de consultas dinâmicas.
drop table if exists pg_temp.kantine_diag_counts;
drop table if exists pg_temp.kantine_diag_checks;
drop table if exists pg_temp.kantine_diag_samples;

create temporary table kantine_diag_counts (
  schema_name text not null,
  table_name text not null,
  existence text not null,
  total bigint,
  notes text
) on commit drop;

create temporary table kantine_diag_checks (
  check_name text not null,
  total bigint,
  detail text
) on commit drop;

create temporary table kantine_diag_samples (
  sample_name text not null,
  row_data jsonb
) on commit drop;

-- ============================================================
-- RESULTADO 1 — existência e contagem das tabelas principais
-- ============================================================
do $$
declare
  item record;
  qualified_name text;
begin
  for item in
    select * from (values
      ('public', 'users'),
      ('public', 'profiles'),
      ('public', 'suppliers'),
      ('public', 'products'),
      ('public', 'supplier_product_links'),
      ('public', 'weekly_demands'),
      ('public', 'weekly_demand_items'),
      ('public', 'purchase_orders'),
      ('public', 'purchase_order_items'),
      ('public', 'quote_requests'),
      ('public', 'quote_request_items'),
      ('public', 'quote_responses'),
      ('public', 'quote_response_lines'),
      ('public', 'purchase_history'),
      ('public', 'quote_history'),
      ('public', 'purchase_receipts'),
      ('public', 'purchase_receipt_items'),
      ('public', 'inventory_movements'),
      ('public', 'inventory_counts'),
      ('public', 'inventory_count_items')
    ) as expected(schema_name, table_name)
  loop
    qualified_name := format('%I.%I', item.schema_name, item.table_name);
    if to_regclass(qualified_name) is null then
      insert into kantine_diag_counts(schema_name, table_name, existence, total, notes)
      values (item.schema_name, item.table_name, 'AUSENTE', null, 'Tabela não existe');
    else
      execute format(
        'insert into kantine_diag_counts(schema_name, table_name, existence, total, notes)
         select %L, %L, %L, count(*), %L from %I.%I',
        item.schema_name,
        item.table_name,
        'EXISTE',
        'Contagem exata',
        item.schema_name,
        item.table_name
      );
    end if;
  end loop;
end
$$;

select *
from kantine_diag_counts
order by schema_name, table_name;

-- ============================================================
-- RESULTADO 2 — colunas realmente existentes nas tabelas críticas
-- ============================================================
select
  table_schema,
  table_name,
  ordinal_position,
  column_name,
  data_type,
  is_nullable,
  column_default
from information_schema.columns
where table_schema in ('public', 'auth')
  and table_name in (
    'users', 'profiles', 'purchase_orders', 'purchase_order_items',
    'quote_requests', 'quote_request_items', 'quote_responses',
    'purchase_receipts', 'purchase_receipt_items', 'inventory_movements'
  )
order by table_schema, table_name, ordinal_position;

-- ============================================================
-- RESULTADO 3 — constraints e regras de integridade
-- ============================================================
select
  ns.nspname as schema_name,
  cls.relname as table_name,
  con.conname as constraint_name,
  case con.contype
    when 'p' then 'PRIMARY KEY'
    when 'f' then 'FOREIGN KEY'
    when 'u' then 'UNIQUE'
    when 'c' then 'CHECK'
    when 'x' then 'EXCLUDE'
    else con.contype::text
  end as constraint_type,
  pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class cls on cls.oid = con.conrelid
join pg_namespace ns on ns.oid = cls.relnamespace
where ns.nspname = 'public'
  and cls.relname in (
    'purchase_orders', 'purchase_order_items',
    'quote_requests', 'quote_request_items',
    'purchase_receipts', 'purchase_receipt_items',
    'inventory_movements'
  )
order by cls.relname, con.conname;

-- ============================================================
-- RESULTADO 4 — RLS, policies e triggers das tabelas operacionais
-- ============================================================
select
  ns.nspname as schema_name,
  cls.relname as table_name,
  cls.relrowsecurity as rls_enabled,
  cls.relforcerowsecurity as rls_forced
from pg_class cls
join pg_namespace ns on ns.oid = cls.relnamespace
where ns.nspname = 'public'
  and cls.relname in (
    'purchase_orders', 'purchase_order_items',
    'quote_requests', 'quote_request_items',
    'purchase_receipts', 'purchase_receipt_items',
    'inventory_movements'
  )
order by cls.relname;

select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'purchase_orders', 'purchase_order_items',
    'quote_requests', 'quote_request_items',
    'purchase_receipts', 'purchase_receipt_items',
    'inventory_movements'
  )
order by tablename, policyname;

select
  event_object_schema as schema_name,
  event_object_table as table_name,
  trigger_name,
  event_manipulation,
  action_timing,
  action_statement
from information_schema.triggers
where event_object_schema = 'public'
  and event_object_table in (
    'purchase_orders', 'purchase_order_items',
    'quote_requests', 'quote_request_items',
    'purchase_receipts', 'purchase_receipt_items',
    'inventory_movements'
  )
order by event_object_table, trigger_name, event_manipulation;

-- ============================================================
-- RESULTADO 5 — funções usadas pelas policies de operação
-- ============================================================
select
  n.nspname as schema_name,
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as arguments,
  pg_get_function_result(p.oid) as return_type,
  pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('is_admin', 'is_manager_or_admin', 'get_my_role')
order by p.proname, arguments;

-- ============================================================
-- RESULTADO 6 — situação dos pedidos, cotações e recebimentos
-- ============================================================
do $$
declare
  has_po boolean := to_regclass('public.purchase_orders') is not null;
  has_poi boolean := to_regclass('public.purchase_order_items') is not null;
  has_q boolean := to_regclass('public.quote_requests') is not null;
  has_qi boolean := to_regclass('public.quote_request_items') is not null;
  has_r boolean := to_regclass('public.purchase_receipts') is not null;
  has_ri boolean := to_regclass('public.purchase_receipt_items') is not null;
  has_m boolean := to_regclass('public.inventory_movements') is not null;
  has_receipt_status boolean;
  has_quote_link boolean;
  has_quote_status boolean;
begin
  has_receipt_status := exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'purchase_orders'
      and column_name = 'receipt_status'
  );
  has_quote_link := exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'quote_requests'
      and column_name = 'converted_purchase_order_id'
  );
  has_quote_status := exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'quote_requests'
      and column_name = 'status'
  );

  if not has_po then
    insert into kantine_diag_checks values ('purchase_orders_missing', 1, 'A tabela purchase_orders não existe');
  elsif not has_receipt_status then
    insert into kantine_diag_checks values ('receipt_status_missing', 1, 'purchase_orders existe, mas a coluna receipt_status não existe');
  else
    execute 'insert into kantine_diag_checks(check_name, total, detail)
             select ''orders_by_receipt_status'', count(*), coalesce(receipt_status, ''<NULL>'')
             from public.purchase_orders group by receipt_status';
    execute 'insert into kantine_diag_checks(check_name, total, detail)
             select ''orders_by_source'', count(*), coalesce(source, ''<NULL>'')
             from public.purchase_orders group by source';
    execute 'insert into kantine_diag_checks(check_name, total, detail)
             select ''orders_pending_without_items'', count(*), ''Pedido pending sem item''
             from public.purchase_orders o
             where o.receipt_status = ''pending''
               and not exists (select 1 from public.purchase_order_items i where i.purchase_order_id = o.id)';
    if has_poi then
      execute 'insert into kantine_diag_checks(check_name, total, detail)
               select ''purchase_items_without_order'', count(*), ''Item apontando para pedido inexistente''
               from public.purchase_order_items i
               left join public.purchase_orders o on o.id = i.purchase_order_id
               where o.id is null';
    end if;
  end if;

  if not has_q then
    insert into kantine_diag_checks values ('quote_requests_missing', 1, 'A tabela quote_requests não existe');
  else
    if has_quote_status then
      execute 'insert into kantine_diag_checks(check_name, total, detail)
               select ''quotes_by_status'', count(*), coalesce(status, ''<NULL>'')
               from public.quote_requests group by status';
    end if;
    if not has_quote_link then
      insert into kantine_diag_checks values ('converted_purchase_order_id_missing', 1, 'quote_requests existe, mas o vínculo da conversão não existe');
    elsif has_po then
      execute 'insert into kantine_diag_checks(check_name, total, detail)
               select ''converted_quotes_without_order'', count(*), ''Cotação convertida apontando para pedido inexistente''
               from public.quote_requests q
               left join public.purchase_orders o on o.id = q.converted_purchase_order_id
               where q.converted_purchase_order_id is not null and o.id is null';
      if has_quote_status then
        execute 'insert into kantine_diag_checks(check_name, total, detail)
                 select ''quotes_with_link_but_status_not_converted'', count(*), ''Vínculo existe, mas status não é converted''
                 from public.quote_requests
                 where converted_purchase_order_id is not null
                   and status <> ''converted''';
        execute 'insert into kantine_diag_checks(check_name, total, detail)
                 select ''quotes_status_converted_without_link'', count(*), ''Status converted sem pedido vinculado''
                 from public.quote_requests
                 where status = ''converted''
                   and converted_purchase_order_id is null';
      end if;
    end if;
    if has_qi then
      execute 'insert into kantine_diag_checks(check_name, total, detail)
               select ''quote_items_without_quote'', count(*), ''Item de cotação apontando para cotação inexistente''
               from public.quote_request_items i
               left join public.quote_requests q on q.id = i.quote_request_id
               where q.id is null';
    end if;
  end if;

  if not has_r then
    insert into kantine_diag_checks values ('purchase_receipts_missing', 1, 'A tabela purchase_receipts não existe');
  elsif has_po then
    execute 'insert into kantine_diag_checks(check_name, total, detail)
             select ''receipts_without_order'', count(*), ''Recebimento apontando para pedido inexistente''
             from public.purchase_receipts r
             left join public.purchase_orders o on o.id = r.purchase_order_id
             where o.id is null';
    execute 'insert into kantine_diag_checks(check_name, total, detail)
             select ''duplicate_receipts_per_order'', count(*), ''Pedidos com mais de um recebimento''
             from (select purchase_order_id from public.purchase_receipts group by purchase_order_id having count(*) > 1) duplicated';
  end if;

  if has_ri and has_r then
    execute 'insert into kantine_diag_checks(check_name, total, detail)
             select ''receipt_items_without_receipt'', count(*), ''Item de recebimento sem recebimento pai''
             from public.purchase_receipt_items i
             left join public.purchase_receipts r on r.id = i.receipt_id
             where r.id is null';
  end if;

  if has_m and has_po then
    execute 'insert into kantine_diag_checks(check_name, total, detail)
             select ''receipt_movements_without_receipt'', count(*), ''Movimento de entrada sem referência de recebimento''
             from public.inventory_movements m
             left join public.purchase_receipts r on r.id = m.reference_id
             where m.movement_type = ''purchase_receipt''
               and (m.reference_id is null or r.id is null)';
  end if;
end
$$;

select *
from kantine_diag_checks
order by check_name, detail;

-- ============================================================
-- RESULTADO 7 — amostras reais dos dados gravados
-- ============================================================
-- São no máximo 50 linhas por entidade e todas as colunas são exibidas
-- em JSON para mostrar exatamente o que o Supabase recebeu.
do $$
declare
  item record;
begin
  for item in
    select * from (values
      ('purchase_orders'),
      ('purchase_order_items'),
      ('quote_requests'),
      ('quote_request_items'),
      ('purchase_receipts'),
      ('purchase_receipt_items'),
      ('inventory_movements')
    ) as expected(table_name)
  loop
    if to_regclass(format('%I.%I', 'public', item.table_name)) is null then
      insert into kantine_diag_samples(sample_name, row_data)
      values (item.table_name, jsonb_build_object('status', 'TABELA AUSENTE'));
    else
      execute format(
        'insert into kantine_diag_samples(sample_name, row_data)
         select %L, to_jsonb(sample_row)
         from (select * from %I.%I limit 50) sample_row',
        item.table_name,
        'public',
        item.table_name
      );
    end if;
  end loop;
end
$$;

select sample_name, row_data
from kantine_diag_samples
order by sample_name;

-- ============================================================
-- RESULTADO 8 — últimos pedidos com vínculo resumido
-- ============================================================
-- Este bloco roda somente se purchase_orders e purchase_order_items existirem.
-- Se uma delas estiver ausente, retorna uma linha explicando o motivo.
do $$
begin
  if to_regclass('public.purchase_orders') is null then
    insert into kantine_diag_samples(sample_name, row_data)
    values ('latest_orders', jsonb_build_object('status', 'purchase_orders ausente'));
  elsif to_regclass('public.purchase_order_items') is null then
    insert into kantine_diag_samples(sample_name, row_data)
    values ('latest_orders', jsonb_build_object('status', 'purchase_order_items ausente'));
  else
    execute $sql$
      insert into kantine_diag_samples(sample_name, row_data)
      select 'latest_orders', jsonb_build_object(
        'order', to_jsonb(o),
        'item_count', (select count(*) from public.purchase_order_items i where i.purchase_order_id = o.id),
        'item_ids', (select coalesce(jsonb_agg(i.id), '[]'::jsonb) from public.purchase_order_items i where i.purchase_order_id = o.id)
      )
      from public.purchase_orders o
      order by o.recorded_at desc nulls last, o.order_date desc nulls last
      limit 50
    $sql$;
  end if;
end
$$;

select sample_name, row_data
from kantine_diag_samples
where sample_name = 'latest_orders'
order by row_data->'order'->>'recorded_at' desc nulls last;

-- Fim. Se os resultados forem extensos, envie primeiro:
-- RESULTADO 1, RESULTADO 2, RESULTADO 6 e RESULTADO 8.
