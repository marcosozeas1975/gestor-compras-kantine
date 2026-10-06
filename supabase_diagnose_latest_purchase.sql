-- ============================================================
-- Diagnóstico do último pedido criado
-- ============================================================
-- Execute depois de gerar um novo pedido e atualizar a página.
-- Esta consulta não altera nenhum dado.

-- 1) Os últimos pedidos e a quantidade real de itens persistidos.
select
  p.id,
  p.recorded_at,
  p.order_date,
  p.source,
  p.supplier_id,
  p.total_amount,
  p.receipt_status,
  count(i.id) as persisted_item_count
from public.purchase_orders p
left join public.purchase_order_items i
  on i.purchase_order_id = p.id
group by
  p.id,
  p.recorded_at,
  p.order_date,
  p.source,
  p.supplier_id,
  p.total_amount,
  p.receipt_status
order by p.recorded_at desc nulls last
limit 10;

-- 2) Todos os itens do pedido mais recente.
select i.*
from public.purchase_order_items i
join (
  select id
  from public.purchase_orders
  order by recorded_at desc nulls last
  limit 1
) latest on latest.id = i.purchase_order_id
order by i.id;

-- 3) Cotação mais recente e seu vínculo com o pedido.
select
  q.id as quote_id,
  q.created_at,
  q.sent_at,
  q.status as quote_status,
  q.converted_purchase_order_id,
  q.supplier_id,
  count(qi.id) as quote_item_count
from public.quote_requests q
left join public.quote_request_items qi
  on qi.quote_request_id = q.id
group by
  q.id,
  q.created_at,
  q.sent_at,
  q.status,
  q.converted_purchase_order_id,
  q.supplier_id
order by q.created_at desc nulls last
limit 5;

-- 4) Checagem resumida para interpretação.
select
  count(*) filter (where receipt_status = 'pending') as pending_orders,
  count(*) filter (where receipt_status = 'not_tracked') as not_tracked_orders,
  count(*) filter (where receipt_status = 'received') as received_orders,
  count(*) as total_orders
from public.purchase_orders;
