-- Conferência pós-migração do Gestor de Compras Kantine
-- Execute depois de supabase_data_migration_2026-09-30.sql.

select 'suppliers' as entity, count(*) as total from public.suppliers
union all select 'products', count(*) from public.products
union all select 'supplier_product_links', count(*) from public.supplier_product_links
union all select 'purchase_history', count(*) from public.purchase_history
union all select 'purchase_orders', count(*) from public.purchase_orders
union all select 'purchase_order_items', count(*) from public.purchase_order_items
union all select 'quote_history', count(*) from public.quote_history
union all select 'quote_requests', count(*) from public.quote_requests
union all select 'quote_request_items', count(*) from public.quote_request_items
union all select 'quote_responses', count(*) from public.quote_responses
union all select 'quote_response_lines', count(*) from public.quote_response_lines
union all select 'weekly_demands', count(*) from public.weekly_demands
union all select 'weekly_demand_items', count(*) from public.weekly_demand_items
union all select 'users', count(*) from public.users
order by entity;

-- Referências órfãs — todas devem retornar zero.
select 'links_without_product' as check_name, count(*) as total
from public.supplier_product_links l
left join public.products p on p.id = l.product_id
where p.id is null
union all
select 'links_without_supplier', count(*)
from public.supplier_product_links l
left join public.suppliers s on s.id = l.supplier_id
where s.id is null
union all
select 'purchase_items_without_order', count(*)
from public.purchase_order_items i
left join public.purchase_orders o on o.id = i.purchase_order_id
where o.id is null
union all
select 'purchase_items_without_product', count(*)
from public.purchase_order_items i
left join public.products p on p.id = i.product_id
where p.id is null
union all
select 'history_without_product', count(*)
from public.purchase_history h
left join public.products p on p.id = h.product_id
where p.id is null
union all
select 'history_without_supplier', count(*)
from public.purchase_history h
left join public.suppliers s on s.id = h.supplier_id
where s.id is null
union all
select 'quote_requests_without_supplier', count(*)
from public.quote_requests q
left join public.suppliers s on s.id = q.supplier_id
where s.id is null
union all
select 'quote_lines_without_response', count(*)
from public.quote_response_lines l
left join public.quote_responses r on r.id = l.response_id
where r.id is null
union all
select 'weekly_items_without_demand', count(*)
from public.weekly_demand_items i
left join public.weekly_demands d on d.id = i.demand_id
where d.id is null
union all
select 'weekly_items_without_product', count(*)
from public.weekly_demand_items i
left join public.products p on p.id = i.product_id
where p.id is null
order by check_name;

-- Usuários da aplicação. Deve existir contato@mogsis.com.br como admin.
select id, email, role, is_active, must_change_password
from public.users
order by created_at;

-- Campos da rotina colaborativa: requisitante e comprador por item.
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name in ('weekly_demand_items', 'purchase_order_items', 'purchase_history')
  and column_name in ('supplier_id', 'current_price', 'requested_at', 'requester_id', 'requester_name_snapshot', 'buyer_id', 'buyer_name_snapshot')
order by table_name, column_name;
