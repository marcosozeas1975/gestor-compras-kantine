-- Conferência pós-migração do Gestor de Compras Kantine
-- Execute depois das migrações de dados, estoque e cancelamento de pedidos.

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
union all select 'purchase_receipts', count(*) from public.purchase_receipts
union all select 'purchase_receipt_items', count(*) from public.purchase_receipt_items
union all select 'inventory_movements', count(*) from public.inventory_movements
union all select 'inventory_counts', count(*) from public.inventory_counts
union all select 'inventory_count_items', count(*) from public.inventory_count_items
union all select 'users', count(*) from public.users
order by entity;

-- Pedidos de compra por situação no controle de recebimento.
select receipt_status, count(*) as total
from public.purchase_orders
group by receipt_status
order by receipt_status;

-- Pedidos cancelados devem permanecer auditáveis e sempre ter motivo.
select order_status, count(*) as total
from public.purchase_orders
group by order_status
order by order_status;

select id, order_date, supplier_id, cancelled_at, cancelled_by, cancelled_by_name_snapshot
from public.purchase_orders
where order_status = 'cancelled'
  and nullif(btrim(cancellation_reason), '') is null;

-- Cotações nunca devem aparecer na fila de recebimentos.
select
  count(*) filter (where q.converted_purchase_order_id is null) as quotes_without_order,
  count(*) filter (where q.converted_purchase_order_id is not null) as quotes_converted
from public.quote_requests q;

-- Um pedido pode ter várias conferências; este relatório mostra os que têm
-- mais de uma entrega para auditoria.
select purchase_order_id, count(*) as total_receipts
from public.purchase_receipts
group by purchase_order_id
having count(*) > 1;

-- Conferências que excedem a quantidade comprada por produto devem retornar zero.
-- As quantidades compradas são somadas por produto para respeitar linhas duplicadas.
with received_by_product as (
  select r.purchase_order_id, i.product_id, sum(i.quantity_received) as total_received
  from public.purchase_receipts r
  join public.purchase_receipt_items i on i.receipt_id = r.id
  group by r.purchase_order_id, i.product_id
), ordered_by_product as (
  select purchase_order_id, product_id, sum(quantity_bought) as quantity_bought
  from public.purchase_order_items
  group by purchase_order_id, product_id
)
select received.purchase_order_id, received.product_id,
       received.total_received, ordered.quantity_bought
from received_by_product received
join ordered_by_product ordered
  on ordered.purchase_order_id = received.purchase_order_id
 and ordered.product_id = received.product_id
where received.total_received > ordered.quantity_bought;

-- Vínculos a linhas de pedido de outro pedido/produto devem retornar zero.
select r.purchase_order_id, ri.id as receipt_item_id,
       ri.purchase_order_item_id, ri.product_id as receipt_product_id,
       oi.purchase_order_id as linked_order_id, oi.product_id as linked_product_id
from public.purchase_receipts r
join public.purchase_receipt_items ri on ri.receipt_id = r.id
join public.purchase_order_items oi on oi.id = ri.purchase_order_item_id
where ri.purchase_order_item_id is not null
  and (oi.purchase_order_id <> r.purchase_order_id or oi.product_id <> ri.product_id);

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
union all
select 'receipt_items_without_receipt', count(*)
from public.purchase_receipt_items i
left join public.purchase_receipts r on r.id = i.receipt_id
where r.id is null
union all
select 'receipt_items_without_product', count(*)
from public.purchase_receipt_items i
left join public.products p on p.id = i.product_id
where p.id is null
union all
select 'movements_without_product', count(*)
from public.inventory_movements m
left join public.products p on p.id = m.product_id
where p.id is null
union all
select 'count_items_without_count', count(*)
from public.inventory_count_items i
left join public.inventory_counts c on c.id = i.inventory_count_id
where c.id is null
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

-- Catálogo de estoque: deve listar item_type, parent_product_id, destination e reason.
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and ((table_name = 'products' and column_name in ('item_type', 'parent_product_id', 'inventory_only'))
    or (table_name = 'inventory_movements' and column_name in ('destination', 'reason')))
order by table_name, column_name;

-- Baixas com destino ou justificativa vazios devem retornar zero.
select count(*) as manual_issues_without_required_fields
from public.inventory_movements
where movement_type = 'manual_issue'
  and (nullif(btrim(destination), '') is null or nullif(btrim(reason), '') is null);
