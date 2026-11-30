import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AppDatabase,
  InventoryCountRecord,
  InventoryMovementRecord,
  PendingProductSuggestion,
  Product,
  ProductItemType,
  PurchaseHistoryEntry,
  PurchaseOrderRecord,
  PurchaseOrderReceiptStatus,
  PurchaseOrderSource,
  PurchaseReceiptRecord,
  QuoteHistoryEntry,
  QuoteRequestRecord,
  QuoteResponseLine,
  QuoteResponseRecord,
  Supplier,
  SupplierProductLink,
  TakeatNfeImportRecord,
  UnitOfMeasure
} from '../types';
import { getSupabaseClient } from './supabaseClient';

const SYNC_DEBOUNCE_MS = 650;
const BATCH_SIZE = 200;

export const CLOUD_REALTIME_TABLES = [
  'weekly_demands',
  'weekly_demand_items',
  'products',
  'suppliers',
  'supplier_product_links',
  'pending_product_suggestions',
  'pending_product_suggestion_suppliers',
  'purchase_history',
  'purchase_orders',
  'purchase_order_items',
  'quote_history',
  'quote_requests',
  'quote_request_items',
  'quote_responses',
  'quote_response_lines',
  'selected_quote_lines',
  'purchase_receipts',
  'purchase_receipt_items',
  'inventory_movements',
  'inventory_counts',
  'inventory_count_items',
  'takeat_nfe_imports'
] as const;

export type CloudRealtimeTable = typeof CLOUD_REALTIME_TABLES[number];

let cloudSyncUserId: string | null = null;
let cloudSyncRole: 'admin' | 'manager' | 'coordinator' = 'manager';
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDatabase: AppDatabase | null = null;
let syncInFlight = false;
let syncAgain = false;
let cloudSyncWaiters: Array<() => void> = [];
type WeeklyDemandSnapshot = NonNullable<AppDatabase['weeklyDemand']>;
let pendingWeeklyDemand: { demand: WeeklyDemandSnapshot; userId: string } | null = null;
let weeklyDemandSyncTimer: ReturnType<typeof setTimeout> | null = null;
let weeklyDemandSyncInFlight = false;

const asUnit = (value: unknown): UnitOfMeasure => {
  const allowed: UnitOfMeasure[] = ['UN', 'CX', 'KG', 'PCT', 'LT', 'L', 'ML', 'FD', 'LATA', 'MÇ'];
  return allowed.includes(value as UnitOfMeasure) ? (value as UnitOfMeasure) : 'UN';
};

const chunks = <T,>(items: T[], size = BATCH_SIZE): T[][] => {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
};

const normalizeError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(typeof error === 'string' ? error : JSON.stringify(error));

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Retorna somente UUIDs válidos para colunas que referenciam auth.users/public.users. */
export function toNullableUuid(value: unknown): string | null {
  const normalized = String(value ?? '').trim();
  return UUID_PATTERN.test(normalized) ? normalized : null;
}

/**
 * Mantém o primeiro ID compatível com versões anteriores e acrescenta um sufixo
 * determinístico quando o snapshot local contém o mesmo filho mais de uma vez.
 * Isso evita o erro do PostgREST 21000 durante um upsert em lote.
 */
export function buildStableChildIds(parentId: string, childKeys: string[]): string[] {
  const occurrences = new Map<string, number>();
  return childKeys.map((childKey) => {
    const base = `${parentId}_${childKey}`;
    const occurrence = occurrences.get(base) || 0;
    occurrences.set(base, occurrence + 1);
    return occurrence === 0 ? base : `${base}_${occurrence}`;
  });
}

/** O Supabase devolve no máximo 1000 linhas por consulta; leia sempre em páginas. */
export const SELECT_PAGE_SIZE = 1000;

/** Colunas com ordem estável por tabela (as sem coluna id usam a chave primária). */
const STABLE_ORDER_COLUMN: Record<string, string> = {
  selected_quote_lines: 'product_id'
};

export async function selectAllPaged<T>(
  client: SupabaseClient,
  table: string,
  columns = '*',
  pageSize = SELECT_PAGE_SIZE
): Promise<T[]> {
  const orderColumn = STABLE_ORDER_COLUMN[table] || 'id';
  const out: T[] = [];
  let useOrder = true;
  for (let from = 0; ; from += pageSize) {
    let query = client.from(table).select(columns);
    if (useOrder) query = query.order(orderColumn, { ascending: true });
    const { data, error } = await query.range(from, from + pageSize - 1);
    if (error) {
      // Tabela sem a coluna de ordenação: recomeça sem ordem explícita.
      if (useOrder && from === 0 && /column|does not exist/i.test(error.message || '')) {
        useOrder = false;
        from = -pageSize;
        continue;
      }
      throw error;
    }
    const rows = (data || []) as T[];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

async function selectAll<T>(client: SupabaseClient, table: string): Promise<T[]> {
  return selectAllPaged<T>(client, table);
}

async function selectAllOptional<T>(client: SupabaseClient, table: string): Promise<T[] | null> {
  try {
    return await selectAll<T>(client, table);
  } catch (error) {
    console.warn(`[Supabase] Tabela opcional ainda indisponível: ${table}`, normalizeError(error).message);
    return null;
  }
}

async function upsertInBatches(client: SupabaseClient, table: string, rows: Record<string, unknown>[]): Promise<void> {
  if (rows.length === 0) return;
  for (const batch of chunks(rows)) {
    const { error } = await client.from(table).upsert(batch);
    if (error) throw error;
  }
}

async function upsertProductRowsCompat(
  client: SupabaseClient,
  rows: Record<string, unknown>[]
): Promise<void> {
  try {
    await upsertInBatches(client, 'products', rows);
  } catch (error) {
    const message = normalizeError(error).message.toLowerCase();
    if (!message.includes('item_type') && !message.includes('parent_product_id') && !message.includes('inventory_only') && !message.includes('takeat_sku') && !message.includes('takeat_barcode')) throw error;
    await upsertInBatches(client, 'products', rows.map(({ item_type: _itemType, parent_product_id: _parentProductId, inventory_only: _inventoryOnly, takeat_sku: _takeatSku, takeat_barcode: _takeatBarcode, ...legacyRow }) => legacyRow));
  }
}

async function upsertSupplierRowsCompat(
  client: SupabaseClient,
  rows: Record<string, unknown>[]
): Promise<void> {
  try {
    await upsertInBatches(client, 'suppliers', rows);
  } catch (error) {
    const message = normalizeError(error).message.toLowerCase();
    if (!message.includes('tax_document')) throw error;
    // Compatibilidade durante a aplicação da migração fiscal; os demais dados
    // do fornecedor continuam sincronizando, sem perder o cadastro local.
    await upsertInBatches(client, 'suppliers', rows.map(({ tax_document: _taxDocument, ...legacyRow }) => legacyRow));
  }
}

async function upsertInventoryMovementRowsCompat(
  client: SupabaseClient,
  rows: Record<string, unknown>[]
): Promise<void> {
  try {
    await upsertInBatches(client, 'inventory_movements', rows);
  } catch (error) {
    const message = normalizeError(error).message.toLowerCase();
    if (!message.includes('destination') && !message.includes('reason')) throw error;
    await upsertInBatches(client, 'inventory_movements', rows.map(({ destination: _destination, reason: _reason, ...legacyRow }) => legacyRow));
  }
}

/**
 * Bases antigas ainda aceitam somente weekly/manual/operational na coluna source.
 * Enquanto a migração Takeat não foi aplicada, preservamos o pedido localmente
 * como regularization e usamos manual apenas no payload legado para não bloquear
 * a gravação. Depois da migração, o payload original volta a ser usado.
 */
export function normalizeLegacyPurchaseOrderSource(
  source: unknown,
  regularizationSchemaMissing: boolean
): unknown {
  return regularizationSchemaMissing && source === 'regularization' ? 'manual' : source;
}

async function upsertPurchaseOrderRowsCompat(
  client: SupabaseClient,
  rows: Record<string, unknown>[]
): Promise<void> {
  let currentRows = rows;
  let regularizationSchemaMissing = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await upsertInBatches(client, 'purchase_orders', currentRows);
      return;
    } catch (error) {
      const message = normalizeError(error).message.toLowerCase();
      const hasCancellationSchemaError = ['order_status', 'cancellation_reason', 'cancelled_at', 'cancelled_by', 'cancelled_by_name_snapshot']
        .some((column) => message.includes(column));
      const hasReceiptStatusSchemaError = message.includes('receipt_status');
      const hasRegularizationSchemaError = ['takeat_nfe_import_id', 'regularization_reason_code', 'regularization_reason']
        .some((column) => message.includes(column));
      const hasLegacySourceConstraintError = currentRows.some((row) => row.source === 'regularization') && (
        message.includes('purchase_orders_source_check') ||
        (message.includes('violates check constraint') && message.includes('source'))
      );
      if (!hasCancellationSchemaError && !hasReceiptStatusSchemaError && !hasRegularizationSchemaError && !hasLegacySourceConstraintError) throw error;
      regularizationSchemaMissing = regularizationSchemaMissing || hasRegularizationSchemaError || hasLegacySourceConstraintError;
      currentRows = currentRows.map((row) => {
        const {
          order_status,
          cancellation_reason,
          cancelled_at,
          cancelled_by,
          cancelled_by_name_snapshot,
          receipt_status,
          takeat_nfe_import_id,
          regularization_reason_code,
          regularization_reason,
          source,
          ...legacyRow
        } = row;
        return {
          ...legacyRow,
          source: normalizeLegacyPurchaseOrderSource(source, regularizationSchemaMissing),
          ...(hasCancellationSchemaError ? {} : { order_status, cancellation_reason, cancelled_at, cancelled_by, cancelled_by_name_snapshot }),
          ...(hasReceiptStatusSchemaError ? {} : { receipt_status }),
          ...(hasRegularizationSchemaError ? {} : { takeat_nfe_import_id, regularization_reason_code, regularization_reason })
        };
      });
    }
  }
  throw new Error('Não foi possível gravar os pedidos no schema atual do Supabase.');
}

async function upsertTakeatNfeRowsCompat(
  client: SupabaseClient,
  rows: Record<string, unknown>[]
): Promise<boolean> {
  try {
    await upsertInBatches(client, 'takeat_nfe_imports', rows);
    return true;
  } catch (error) {
    const message = normalizeError(error).message;
    if (/relation .*takeat_nfe_imports.* does not exist|could not find the table/i.test(message)) {
      console.warn('[Supabase] A migração Takeat ainda não foi aplicada; NF-e mantida localmente.');
      return false;
    }
    throw error;
  }
}

export function findStaleIds(existingIds: string[], desiredIds: string[]): string[] {
  const desired = new Set(desiredIds);
  return existingIds.filter((id) => Boolean(id) && !desired.has(id));
}

export function buildQuoteRequestCloudRow(request: QuoteRequestRecord, userId?: string): Record<string, unknown> {
  return {
    id: request.id,
    supplier_id: request.supplierId,
    order_date: request.orderDate,
    created_at: request.createdAt,
    sent_at: request.sentAt || null,
    status: request.status,
    converted_purchase_order_id: request.convertedPurchaseOrderId || null,
    message: request.message,
    created_by: toNullableUuid(userId)
  };
}

/** Monta registros mínimos de catálogo para garantir a FK do item de cotação. */
export function buildQuoteProductCloudRows(products: Product[], productIds: string[]): Record<string, unknown>[] {
  const requestedIds = new Set(productIds);
  const uniqueProducts = new Map<string, Product>();
  products.forEach((product) => {
    if (requestedIds.has(product.id) && !uniqueProducts.has(product.id)) uniqueProducts.set(product.id, product);
  });
  return Array.from(uniqueProducts.values()).map((product) => ({
    id: product.id,
    name: product.name,
    category: product.category,
    unit: product.unit
  }));
}

export function buildQuoteRequestItemCloudRows(request: QuoteRequestRecord): Record<string, unknown>[] {
  return request.items.map((item, index) => ({
    id: `${request.id}_${item.productId}_${index}`,
    quote_request_id: request.id,
    product_id: item.productId,
    product_name_snapshot: item.productName,
    unit: item.unit,
    quantity: item.quantity,
    unit_price: item.unitPrice ?? null,
    notes: item.notes || null
  }));
}

/** Grava catálogo, cotação e linhas diretamente, sem depender do snapshot global. */
export async function saveQuoteRequestToSupabase(
  request: QuoteRequestRecord,
  userId: string | undefined,
  products: Product[]
): Promise<void> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase não está configurado para salvar a cotação.');

  await waitForCloudDatabaseSync();
  const requestedProductIds = Array.from(new Set(request.items.map((item) => item.productId)));
  const productRows = buildQuoteProductCloudRows(products, requestedProductIds);
  const availableProductIds = new Set(productRows.map((row) => String(row.id)));
  const missingProductNames = Array.from(new Set(request.items
    .filter((item) => !availableProductIds.has(item.productId))
    .map((item) => item.productName)));
  if (missingProductNames.length > 0) {
    throw new Error(`Produto(s) não localizado(s) no catálogo carregado: ${missingProductNames.join(', ')}. Atualize ou substitua esses itens antes de gerar a cotação.`);
  }

  // As linhas possuem FK para products. Sincronize primeiro os registros mínimos
  // selecionados, pois a sincronização geral de catálogo pode ainda estar pendente.
  await upsertInBatches(client, 'products', productRows);

  const { data: existingRequest, error: existingRequestError } = await client
    .from('quote_requests')
    .select('id')
    .eq('id', request.id)
    .maybeSingle();
  if (existingRequestError) throw existingRequestError;

  await upsertInBatches(client, 'quote_requests', [buildQuoteRequestCloudRow(request, userId)]);
  const rows = buildQuoteRequestItemCloudRows(request);
  try {
    await upsertInBatches(client, 'quote_request_items', rows);
  } catch (error) {
    if (normalizeError(error).message.toLowerCase().includes('unit_price')) {
      await upsertInBatches(client, 'quote_request_items', rows.map(({ unit_price: _unitPrice, ...legacyRow }) => legacyRow));
    } else {
      if (!existingRequest) {
        const { error: cleanupError } = await client.from('quote_requests').delete().eq('id', request.id);
        if (cleanupError) console.error('[Supabase] Não foi possível remover o cabeçalho vazio da cotação após falha dos itens:', cleanupError);
      }
      throw error;
    }
  }

  const { data: existing, error: existingError } = await client
    .from('quote_request_items')
    .select('id')
    .eq('quote_request_id', request.id);
  if (existingError) throw existingError;
  const desiredIds = new Set(rows.map((row) => String(row.id)));
  const staleIds = ((existing || []) as Array<{ id: string }>)
    .map((row) => row.id)
    .filter((id) => !desiredIds.has(id));
  if (staleIds.length > 0) {
    const { error: deleteError } = await client
      .from('quote_request_items')
      .delete()
      .eq('quote_request_id', request.id)
      .in('id', staleIds);
    if (deleteError) throw deleteError;
  }
}

export async function deleteQuoteRequestFromSupabase(quoteRequestId: string): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  const { error } = await client.from('quote_requests').delete().eq('id', quoteRequestId);
  if (error) throw error;
}

async function deleteByIdsNotIn(
  client: SupabaseClient,
  table: string,
  idColumn: string,
  desiredIds: string[],
  options: { allowEmpty?: boolean } = {}
): Promise<void> {
  // A missing desired set means the caller is not asking for replacement.
  if (!options.allowEmpty && desiredIds.length === 0) return;
  const data = await selectAllPaged<Record<string, string>>(client, table, idColumn);
  const stale = findStaleIds(
    (data as unknown as Array<Record<string, string>>)
      .map((row) => row[idColumn])
      .filter((id): id is string => Boolean(id)),
    desiredIds
  );
  for (const batch of chunks(stale)) {
    if (batch.length === 0) continue;
    const { error: deleteError } = await client.from(table).delete().in(idColumn, batch);
    if (deleteError) throw deleteError;
  }
}

/** Exclui um pedido somente quando o usuário acionou exclusão/reabertura. */
export async function deletePurchaseOrderFromSupabase(purchaseOrderId: string): Promise<void> {
  const client = getSupabaseClient();
  if (!client || !purchaseOrderId) return;

  const { data: receipts, error: receiptLookupError } = await client
    .from('purchase_receipts')
    .select('id')
    .eq('purchase_order_id', purchaseOrderId);
  if (receiptLookupError) throw receiptLookupError;

  const receiptIds = (receipts || []).map((receipt) => receipt.id).filter(Boolean);
  if (receiptIds.length > 0) {
    const { data: receiptItems, error: receiptItemsLookupError } = await client
      .from('purchase_receipt_items')
      .select('quantity_received')
      .in('receipt_id', receiptIds);
    if (receiptItemsLookupError) throw receiptItemsLookupError;
    if ((receiptItems || []).some((item) => Number(item.quantity_received || 0) > 0)) {
      throw new Error('Este pedido já possui quantidade recebida no Supabase e não pode ser excluído.');
    }

    const { error: movementDeleteError } = await client
      .from('inventory_movements')
      .delete()
      .eq('movement_type', 'purchase_receipt')
      .in('reference_id', receiptIds);
    if (movementDeleteError) throw movementDeleteError;

    const { error: receiptItemsError } = await client
      .from('purchase_receipt_items')
      .delete()
      .in('receipt_id', receiptIds);
    if (receiptItemsError) throw receiptItemsError;

    const { error: receiptsDeleteError } = await client
      .from('purchase_receipts')
      .delete()
      .eq('purchase_order_id', purchaseOrderId);
    if (receiptsDeleteError) throw receiptsDeleteError;
  }

  const { error: itemError } = await client
    .from('purchase_order_items')
    .delete()
    .eq('purchase_order_id', purchaseOrderId);
  if (itemError) throw itemError;

  const { error: orderError } = await client
    .from('purchase_orders')
    .delete()
    .eq('id', purchaseOrderId);
  if (orderError) throw orderError;
}

/** Marca um pedido como cancelado sem apagar o registro nem seus itens. */
export async function cancelPurchaseOrderInSupabase(
  purchaseOrderId: string,
  input: { reason: string; cancelledBy?: string; cancelledByName?: string }
): Promise<void> {
  const client = getSupabaseClient();
  if (!client || !purchaseOrderId) return;
  const reason = input.reason.trim();
  if (!reason) throw new Error('Informe obrigatoriamente o motivo do cancelamento.');
  const { error } = await client
    .from('purchase_orders')
    .update({
      order_status: 'cancelled',
      cancellation_reason: reason,
      cancelled_at: new Date().toISOString(),
      cancelled_by: toNullableUuid(input.cancelledBy),
      cancelled_by_name_snapshot: input.cancelledByName?.trim() || null
    })
    .eq('id', purchaseOrderId);
  if (error) throw error;
}

export function buildPurchaseOrderCloudRow(
  order: PurchaseOrderRecord,
  userId?: string,
  fallbacks: { source?: PurchaseOrderSource; receiptStatus?: PurchaseOrderReceiptStatus } = {}
): Record<string, unknown> {
  const orderDate = order.orderDate || new Date().toISOString().split('T')[0];
  return {
    id: order.id,
    order_date: orderDate,
    recorded_at: order.recordedAt || new Date().toISOString(),
    // O banco legado mantém esta coluna obrigatória. Ela não representa mais
    // a lógica operacional, portanto usamos um rótulo de compatibilidade.
    week_label: order.weekLabel?.trim() || `Compra operacional de ${orderDate.split('-').reverse().join('/')}`,
    supplier_id: order.supplierId,
    source: order.source || fallbacks.source || 'weekly',
    takeat_nfe_import_id: order.takeatNfeImportId || null,
    regularization_reason_code: order.regularizationReasonCode || null,
    regularization_reason: order.regularizationReason || null,
    order_status: order.orderStatus || 'active',
    cancellation_reason: order.cancellationReason || null,
    cancelled_at: order.cancelledAt || null,
    cancelled_by: toNullableUuid(order.cancelledBy),
    cancelled_by_name_snapshot: order.cancelledByName || null,
    receipt_status: order.receiptStatus || fallbacks.receiptStatus || 'not_tracked',
    total_amount: order.totalAmount || 0,
    created_by: toNullableUuid(userId)
  };
}

export function buildPurchaseOrderItemCloudRows(order: PurchaseOrderRecord): Record<string, unknown>[] {
  const itemIds = buildStableChildIds(order.id, order.items.map((item) => item.productId));
  return order.items.map((item, index) => ({
    id: item.lineId || itemIds[index],
    purchase_order_id: order.id,
    product_id: item.productId,
    product_name_snapshot: item.productName,
    unit: item.unit,
    quantity_requested: item.quantityRequested ?? null,
    quantity_bought: item.quantityBought,
    price_paid: item.pricePaid ?? null,
    supplier_id: item.supplierId,
    requester_id: toNullableUuid(item.requesterId),
    requester_name_snapshot: item.requesterName || null,
    buyer_id: toNullableUuid(item.buyerId),
    buyer_name_snapshot: item.buyerName || null,
    notes: item.notes || null
  }));
}

/**
 * Persiste o pedido recém-confirmado sem depender do snapshot completo.
 *
 * O snapshot geral continua sendo enviado para históricos e catálogo, mas não
 * pode ser a única forma de gravar a compra: uma linha legada inválida ou uma
 * demanda semanal incompleta não deve impedir o pedido atual de chegar ao
 * estoque. Esta função é chamada somente depois da confirmação explícita.
 */
export async function savePurchaseOrderToSupabase(
  order: PurchaseOrderRecord,
  userId?: string,
  quoteRequestId?: string
): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  if (!order.supplierId) throw new Error('O pedido não possui fornecedor para gravação online.');
  if (order.items.length === 0) throw new Error('O pedido não possui itens para gravação online.');

  const orderRow = buildPurchaseOrderCloudRow(order, userId, {
    source: 'operational',
    receiptStatus: 'pending'
  });
  await upsertPurchaseOrderRowsCompat(client, [orderRow]);

  await upsertInBatches(client, 'purchase_order_items', buildPurchaseOrderItemCloudRows(order));

  if (quoteRequestId) {
    const { error } = await client
      .from('quote_requests')
      .update({ status: 'converted', converted_purchase_order_id: order.id })
      .eq('id', quoteRequestId);
    if (error) throw error;
  }
}

export function enableCloudDatabaseSync(userId: string, role: 'admin' | 'manager' | 'coordinator'): void {
  cloudSyncUserId = userId;
  cloudSyncRole = role;
}

export function disableCloudDatabaseSync(): void {
  cloudSyncUserId = null;
  cloudSyncRole = 'manager';
  pendingDatabase = null;
  pendingWeeklyDemand = null;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  if (weeklyDemandSyncTimer) clearTimeout(weeklyDemandSyncTimer);
  weeklyDemandSyncTimer = null;
  const waiters = cloudSyncWaiters;
  cloudSyncWaiters = [];
  waiters.forEach((resolve) => resolve());
}

export function queueCloudDatabaseSync(database: AppDatabase): void {
  if (!cloudSyncUserId || !getSupabaseClient()) return;
  pendingDatabase = database;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void flushCloudDatabaseSync();
  }, SYNC_DEBOUNCE_MS);
}

function resolveCloudSyncWaiters(): void {
  if (syncTimer || pendingDatabase || syncInFlight || syncAgain) return;
  const waiters = cloudSyncWaiters;
  cloudSyncWaiters = [];
  waiters.forEach((resolve) => resolve());
}

/** Aguarda o snapshot inteiro ser enviado antes de uma hidratação Realtime. */
export function waitForCloudDatabaseSync(): Promise<void> {
  if (!syncTimer && !pendingDatabase && !syncInFlight && !syncAgain) return Promise.resolve();
  return new Promise((resolve) => cloudSyncWaiters.push(resolve));
}

export function queueWeeklyDemandSync(demand: WeeklyDemandSnapshot, userId: string): void {
  if (!getSupabaseClient()) return;
  pendingWeeklyDemand = { demand, userId };
  if (weeklyDemandSyncTimer) clearTimeout(weeklyDemandSyncTimer);
  weeklyDemandSyncTimer = setTimeout(() => {
    weeklyDemandSyncTimer = null;
    void flushWeeklyDemandSync();
  }, SYNC_DEBOUNCE_MS);
}

async function flushWeeklyDemandSync(): Promise<void> {
  if (!pendingWeeklyDemand || weeklyDemandSyncInFlight) return;
  const next = pendingWeeklyDemand;
  pendingWeeklyDemand = null;
  weeklyDemandSyncInFlight = true;
  try {
    const client = getSupabaseClient();
    if (!client) return;
    const { demand, userId } = next;
    const cloudUserId = toNullableUuid(userId);
    await upsertInBatches(client, 'weekly_demands', [{
      id: demand.id,
      order_date: demand.orderDate,
      title: demand.title,
      status: demand.status,
      generated_by: toNullableUuid(demand.generatedBy) || cloudUserId,
      updated_at: demand.updatedAt
    }]);
    const itemIds = buildStableChildIds(demand.id, demand.items.map((item) => item.productId));
    const rows = demand.items.map((item, index) => ({
      id: itemIds[index],
      demand_id: demand.id,
      product_id: item.productId,
      product_name_snapshot: item.productName,
      category_snapshot: item.category,
      unit: item.unit,
      desired_quantity: item.desiredQuantity ?? null,
      last_purchased_quantity: item.lastPurchasedQuantity ?? null,
      requested_at: item.requestedAt || new Date().toISOString(),
      current_price: item.currentPrice ?? null,
      supplier_id: item.supplierId || null,
      requester_id: toNullableUuid(item.requesterId),
      requester_name_snapshot: item.requesterName || null,
      buyer_id: toNullableUuid(item.buyerId),
      buyer_name_snapshot: item.buyerName || null,
      notes: item.notes || null,
      sort_order: index
    }));
    try {
      await upsertInBatches(client, 'weekly_demand_items', rows);
    } catch (error) {
      const message = normalizeError(error).message.toLowerCase();
      const optionalColumnMissing = message.includes('buyer_id') || message.includes('buyer_name_snapshot') || message.includes('requester_id') || message.includes('requester_name_snapshot') || message.includes('requested_at') || message.includes('current_price') || message.includes('supplier_id');
      if (!optionalColumnMissing) throw error;
      // A demanda básica continua funcionando mesmo antes de o administrador
      // aplicar a migração colaborativa com os campos de negociação.
      await upsertInBatches(client, 'weekly_demand_items', rows.map(({ current_price: _price, supplier_id: _supplier, requested_at: _requestedAt, requester_id: _requester, requester_name_snapshot: _requesterName, buyer_id: _buyer, buyer_name_snapshot: _buyerName, ...legacyRow }) => legacyRow));
    }
    const { data: existing, error: existingError } = await client
      .from('weekly_demand_items')
      .select('id')
      .eq('demand_id', demand.id);
    if (existingError) throw existingError;
    const desiredIds = new Set(rows.map((row) => row.id));
    const staleIds = ((existing || []) as Array<{ id: string }>)
      .map((row) => row.id)
      .filter((id) => !desiredIds.has(id));
    if (staleIds.length > 0) {
      const { error: deleteError } = await client
        .from('weekly_demand_items')
        .delete()
        .eq('demand_id', demand.id)
        .in('id', staleIds);
      if (deleteError) throw deleteError;
    }
  } catch (error) {
    console.error('[Supabase] Falha ao sincronizar a demanda semanal:', normalizeError(error));
  } finally {
    weeklyDemandSyncInFlight = false;
    if (pendingWeeklyDemand) void flushWeeklyDemandSync();
  }
}

/**
 * Escuta alterações colaborativas do Supabase e agrupa eventos próximos em
 * uma única recarga do snapshot. Não aplicamos payloads parciais localmente:
 * a recarga completa evita conflitos entre tabelas relacionadas.
 */
export function subscribeToCloudDatabaseChanges(
  onChange: () => void | Promise<void>,
  tables: readonly CloudRealtimeTable[] = CLOUD_REALTIME_TABLES,
  debounceMs = 450
): () => void {
  const client = getSupabaseClient();
  if (!client || tables.length === 0) return () => undefined;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const scheduleReload = () => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!disposed) void onChange();
    }, debounceMs);
  };

  const channelName = `kantine-cloud-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let channel = client.channel(channelName);
  tables.forEach((table) => {
    channel = channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table },
      scheduleReload
    );
  });
  void channel.subscribe((status) => {
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      console.warn(`[Supabase] Realtime indisponível (${status}). A tela continuará com recarga manual.`);
    }
  });

  return () => {
    disposed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    void client.removeChannel(channel);
  };
}

export async function flushCloudDatabaseSync(): Promise<void> {
  if (!cloudSyncUserId || !pendingDatabase) {
    resolveCloudSyncWaiters();
    return;
  }
  if (syncInFlight) {
    syncAgain = true;
    return;
  }

  const database = pendingDatabase;
  pendingDatabase = null;
  syncInFlight = true;
  try {
    await saveDatabaseToSupabase(database, cloudSyncUserId, cloudSyncRole);
  } catch (error) {
    // The local database remains authoritative during a transient outage. The UI
    // can keep working offline and the next local save will retry the cloud sync.
    console.error('[Supabase] Falha ao sincronizar banco local:', normalizeError(error));
  } finally {
    syncInFlight = false;
    if (syncAgain || pendingDatabase) {
      syncAgain = false;
      void flushCloudDatabaseSync();
    } else {
      resolveCloudSyncWaiters();
    }
  }
}

export async function loadDatabaseFromSupabase(): Promise<Partial<AppDatabase> | null> {
  const client = getSupabaseClient();
  if (!client) return null;

  const [
    supplierRows,
    productRows,
    linkRows,
    suggestionRows,
    suggestionSupplierRows,
    purchaseOrderRows,
    purchaseItemRows,
    purchaseHistoryRows,
    quoteHistoryRows,
    quoteRequestRows,
    quoteItemRows,
    quoteResponseRows,
    quoteLineRows,
    selectedQuoteRows,
    weeklyDemandRows,
    weeklyDemandItemRows,
    purchaseReceiptRows,
    purchaseReceiptItemRows,
    inventoryMovementRows,
    inventoryCountRows,
    inventoryCountItemRows,
    takeatNfeImportRows
  ] = await Promise.all([
    selectAll<Record<string, unknown>>(client, 'suppliers'),
    selectAll<Record<string, unknown>>(client, 'products'),
    selectAll<Record<string, unknown>>(client, 'supplier_product_links'),
    selectAll<Record<string, unknown>>(client, 'pending_product_suggestions'),
    selectAll<Record<string, unknown>>(client, 'pending_product_suggestion_suppliers'),
    selectAll<Record<string, unknown>>(client, 'purchase_orders'),
    selectAll<Record<string, unknown>>(client, 'purchase_order_items'),
    selectAll<Record<string, unknown>>(client, 'purchase_history'),
    selectAll<Record<string, unknown>>(client, 'quote_history'),
    selectAll<Record<string, unknown>>(client, 'quote_requests'),
    selectAll<Record<string, unknown>>(client, 'quote_request_items'),
    selectAll<Record<string, unknown>>(client, 'quote_responses'),
    selectAll<Record<string, unknown>>(client, 'quote_response_lines'),
    selectAll<Record<string, unknown>>(client, 'selected_quote_lines'),
    selectAll<Record<string, unknown>>(client, 'weekly_demands'),
    selectAll<Record<string, unknown>>(client, 'weekly_demand_items'),
    selectAllOptional<Record<string, unknown>>(client, 'purchase_receipts'),
    selectAllOptional<Record<string, unknown>>(client, 'purchase_receipt_items'),
    selectAllOptional<Record<string, unknown>>(client, 'inventory_movements'),
    selectAllOptional<Record<string, unknown>>(client, 'inventory_counts'),
    selectAllOptional<Record<string, unknown>>(client, 'inventory_count_items'),
    selectAllOptional<Record<string, unknown>>(client, 'takeat_nfe_imports')
  ]);

  const supplierMap = new Map<string, Supplier>();
  supplierRows.forEach((row) => {
    const supplier: Supplier = {
      id: String(row.id),
      name: String(row.name || ''),
      taxDocument: row.tax_document ? String(row.tax_document) : undefined,
      contactName: row.contact_name ? String(row.contact_name) : undefined,
      email: row.email ? String(row.email) : undefined,
      phone: row.phone ? String(row.phone) : undefined,
      paymentCondition: row.payment_condition ? String(row.payment_condition) : undefined,
      paymentMethod: row.payment_method ? String(row.payment_method) : undefined,
      deliveryDeadline: row.delivery_deadline ? String(row.delivery_deadline) : undefined
    };
    supplierMap.set(supplier.id, supplier);
  });

  const links: SupplierProductLink[] = linkRows.map((row) => ({
    id: String(row.id),
    productId: String(row.product_id),
    supplierId: String(row.supplier_id),
    linkedAt: String(row.linked_at || new Date().toISOString()),
    source: (row.source === 'imported' || row.source === 'purchase' ? row.source : 'manual') as SupplierProductLink['source']
  }));

  const historiesByProduct = new Map<string, PurchaseHistoryEntry[]>();
  purchaseHistoryRows.forEach((row) => {
    const entry: PurchaseHistoryEntry = {
      id: String(row.id),
      date: String(row.purchase_date),
      weekLabel: String(row.week_label || ''),
      purchaseOrderId: row.purchase_order_id ? String(row.purchase_order_id) : undefined,
      quantityRequested: row.quantity_requested == null ? undefined : Number(row.quantity_requested),
      quantityBought: row.quantity_bought == null ? undefined : Number(row.quantity_bought),
      pricePaid: row.price_paid == null ? undefined : Number(row.price_paid),
      supplierId: row.supplier_id ? String(row.supplier_id) : undefined,
      requesterId: row.requester_id ? String(row.requester_id) : undefined,
      requesterName: row.requester_name_snapshot ? String(row.requester_name_snapshot) : undefined,
      buyerId: row.buyer_id ? String(row.buyer_id) : undefined,
      buyerName: row.buyer_name_snapshot ? String(row.buyer_name_snapshot) : undefined
    };
    const list = historiesByProduct.get(String(row.product_id)) || [];
    list.push(entry);
    historiesByProduct.set(String(row.product_id), list);
  });

  const linksByProduct = new Map<string, string[]>();
  links.forEach((link) => {
    const list = linksByProduct.get(link.productId) || [];
    list.push(link.supplierId);
    linksByProduct.set(link.productId, list);
  });

  const products: Product[] = productRows.map((row) => ({
    id: String(row.id),
    name: String(row.name || ''),
    category: String(row.category || 'Geral'),
    unit: asUnit(row.unit),
    takeatSku: row.takeat_sku ? String(row.takeat_sku) : undefined,
    takeatBarcode: row.takeat_barcode ? String(row.takeat_barcode) : undefined,
    itemType: (row.item_type === 'subproduct' ? 'subproduct' : 'product') as ProductItemType,
    parentProductId: row.parent_product_id ? String(row.parent_product_id) : undefined,
    inventoryOnly: row.inventory_only === true,
    defaultSupplierId: row.default_supplier_id ? String(row.default_supplier_id) : undefined,
    supplierIds: Array.from(new Set(linksByProduct.get(String(row.id)) || (row.default_supplier_id ? [String(row.default_supplier_id)] : []))),
    history: historiesByProduct.get(String(row.id)) || []
  }));

  const suggestionSupplierMap = new Map<string, string[]>();
  suggestionSupplierRows.forEach((row) => {
    const list = suggestionSupplierMap.get(String(row.suggestion_id)) || [];
    list.push(String(row.supplier_id));
    suggestionSupplierMap.set(String(row.suggestion_id), list);
  });
  const pendingProductSuggestions: PendingProductSuggestion[] = suggestionRows
    .filter((row) => !row.approved_at && !row.rejected_at)
    .map((row) => ({
      id: String(row.id),
      name: String(row.name || ''),
      category: String(row.category || 'Geral'),
      unit: asUnit(row.unit),
      supplierIds: suggestionSupplierMap.get(String(row.id)) || [],
      createdAt: String(row.created_at || new Date().toISOString()),
      submittedBy: row.submitted_by_role === 'admin' ? 'buyer' : 'manager'
    }));

  const purchaseItemsByOrder = new Map<string, PurchaseOrderRecord['items']>();
  purchaseItemRows.forEach((row) => {
    const items = purchaseItemsByOrder.get(String(row.purchase_order_id)) || [];
    items.push({
      lineId: String(row.id),
      productId: String(row.product_id),
      productName: String(row.product_name_snapshot || ''),
      unit: asUnit(row.unit),
      quantityRequested: row.quantity_requested == null ? undefined : Number(row.quantity_requested),
      quantityBought: Number(row.quantity_bought || 0),
      pricePaid: row.price_paid == null ? undefined : Number(row.price_paid),
      supplierId: String(row.supplier_id),
      requesterId: row.requester_id ? String(row.requester_id) : undefined,
      requesterName: row.requester_name_snapshot ? String(row.requester_name_snapshot) : undefined,
      buyerId: row.buyer_id ? String(row.buyer_id) : undefined,
      buyerName: row.buyer_name_snapshot ? String(row.buyer_name_snapshot) : undefined,
      notes: row.notes ? String(row.notes) : undefined
    });
    purchaseItemsByOrder.set(String(row.purchase_order_id), items);
  });
  const purchaseOrders: PurchaseOrderRecord[] = purchaseOrderRows.map((row) => ({
    id: String(row.id),
    orderDate: String(row.order_date),
    recordedAt: String(row.recorded_at || new Date().toISOString()),
    weekLabel: String(row.week_label || ''),
    supplierId: String(row.supplier_id),
    source: row.source === 'manual' ? 'manual' : row.source === 'operational' ? 'operational' : row.source === 'regularization' ? 'regularization' : 'weekly',
    takeatNfeImportId: row.takeat_nfe_import_id ? String(row.takeat_nfe_import_id) : undefined,
    regularizationReasonCode: row.regularization_reason_code ? String(row.regularization_reason_code) : undefined,
    regularizationReason: row.regularization_reason ? String(row.regularization_reason) : undefined,
    orderStatus: row.order_status === 'cancelled' ? 'cancelled' : 'active',
    cancellationReason: row.cancellation_reason ? String(row.cancellation_reason) : undefined,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : undefined,
    cancelledBy: row.cancelled_by ? String(row.cancelled_by) : undefined,
    cancelledByName: row.cancelled_by_name_snapshot ? String(row.cancelled_by_name_snapshot) : undefined,
    receiptStatus: row.receipt_status === 'pending' || row.receipt_status === 'partially_received' || row.receipt_status === 'received' || row.receipt_status === 'not_tracked'
      ? row.receipt_status
      : undefined,
    totalAmount: Number(row.total_amount || 0),
    items: purchaseItemsByOrder.get(String(row.id)) || []
  }));

  const receiptItemsByReceipt = new Map<string, PurchaseReceiptRecord['items']>();
  (purchaseReceiptItemRows || []).forEach((row) => {
    const items = receiptItemsByReceipt.get(String(row.receipt_id)) || [];
    items.push({
      purchaseOrderItemId: row.purchase_order_item_id ? String(row.purchase_order_item_id) : undefined,
      orderProductId: row.order_product_id ? String(row.order_product_id) : undefined,
      orderQuantityReceived: row.order_quantity_received == null ? undefined : Number(row.order_quantity_received),
      orderConversionFactor: row.order_conversion_factor == null ? undefined : Number(row.order_conversion_factor),
      stockQuantityReceived: row.stock_quantity_received == null ? undefined : Number(row.stock_quantity_received),
      stockUnit: row.stock_unit == null ? undefined : asUnit(row.stock_unit),
      stockConversionFactor: row.stock_conversion_factor == null ? undefined : Number(row.stock_conversion_factor),
      receivedStockUnitPrice: row.received_stock_unit_price == null ? undefined : Number(row.received_stock_unit_price),
      receivedLineTotal: row.received_line_total == null ? undefined : Number(row.received_line_total),
      productId: String(row.product_id),
      productName: String(row.product_name_snapshot || ''),
      unit: asUnit(row.unit),
      quantityOrdered: Number(row.quantity_ordered || 0),
      quantityReceived: Number(row.quantity_received || 0),
      orderedUnitPrice: row.ordered_unit_price == null ? undefined : Number(row.ordered_unit_price),
      receivedUnitPrice: row.received_unit_price == null ? undefined : Number(row.received_unit_price),
      notes: row.notes ? String(row.notes) : undefined
    });
    receiptItemsByReceipt.set(String(row.receipt_id), items);
  });
  const purchaseReceipts: PurchaseReceiptRecord[] | undefined = purchaseReceiptRows?.map((row) => ({
    id: String(row.id),
    purchaseOrderId: String(row.purchase_order_id),
    receivedDate: String(row.received_date),
    receivedAt: String(row.received_at || new Date().toISOString()),
    confirmedBy: row.confirmed_by ? String(row.confirmed_by) : undefined,
    confirmedByName: row.confirmed_by_name_snapshot ? String(row.confirmed_by_name_snapshot) : undefined,
    notes: row.notes ? String(row.notes) : undefined,
    items: receiptItemsByReceipt.get(String(row.id)) || []
  }));
  const inventoryMovements: InventoryMovementRecord[] | undefined = inventoryMovementRows?.map((row) => ({
    id: String(row.id),
    productId: String(row.product_id),
    productName: String(row.product_name_snapshot || ''),
    unit: asUnit(row.unit),
    movementType: (row.movement_type === 'manual_issue' || row.movement_type === 'inventory_adjustment' ? row.movement_type : 'purchase_receipt') as InventoryMovementRecord['movementType'],
    quantityDelta: Number(row.quantity_delta || 0),
    unitCost: row.unit_cost == null ? undefined : Number(row.unit_cost),
    movementDate: String(row.movement_date),
    referenceId: row.reference_id ? String(row.reference_id) : undefined,
    destination: row.destination ? String(row.destination) : undefined,
    reason: row.reason ? String(row.reason) : undefined,
    notes: row.notes ? String(row.notes) : undefined,
    createdBy: row.created_by ? String(row.created_by) : undefined,
    createdByName: row.created_by_name_snapshot ? String(row.created_by_name_snapshot) : undefined
  }));
  const countItemsByCount = new Map<string, InventoryCountRecord['items']>();
  (inventoryCountItemRows || []).forEach((row) => {
    const items = countItemsByCount.get(String(row.inventory_count_id)) || [];
    items.push({
      productId: String(row.product_id),
      productName: String(row.product_name_snapshot || ''),
      unit: asUnit(row.unit),
      systemQuantity: Number(row.system_quantity || 0),
      countedQuantity: Number(row.counted_quantity || 0),
      adjustmentQuantity: Number(row.adjustment_quantity || 0),
      notes: row.notes ? String(row.notes) : undefined
    });
    countItemsByCount.set(String(row.inventory_count_id), items);
  });
  const inventoryCounts: InventoryCountRecord[] | undefined = inventoryCountRows?.map((row) => ({
    id: String(row.id),
    countedDate: String(row.counted_date),
    countedAt: String(row.counted_at || new Date().toISOString()),
    countedBy: row.counted_by ? String(row.counted_by) : undefined,
    countedByName: row.counted_by_name_snapshot ? String(row.counted_by_name_snapshot) : undefined,
    notes: row.notes ? String(row.notes) : undefined,
    items: countItemsByCount.get(String(row.id)) || []
  }));

  const quoteLinesByResponse = new Map<string, QuoteResponseLine[]>();
  quoteLineRows.forEach((row) => {
    const lines = quoteLinesByResponse.get(String(row.response_id)) || [];
    lines.push({
      id: String(row.id),
      productId: row.product_id ? String(row.product_id) : undefined,
      productName: String(row.product_name || ''),
      unit: asUnit(row.unit),
      requestedQuantity: row.requested_quantity == null ? undefined : Number(row.requested_quantity),
      quotedQuantity: row.quoted_quantity == null ? undefined : Number(row.quoted_quantity),
      unitPrice: row.unit_price == null ? undefined : Number(row.unit_price),
      totalPrice: row.total_price == null ? undefined : Number(row.total_price),
      notes: row.notes ? String(row.notes) : undefined,
      quoted: Boolean(row.quoted),
      matchStatus: row.match_status === 'ambiguous' || row.match_status === 'unmatched' ? row.match_status : 'matched',
      confidence: Number(row.confidence ?? 1)
    });
    quoteLinesByResponse.set(String(row.response_id), lines);
  });
  const responseMap = new Map<string, QuoteResponseRecord>();
  quoteResponseRows.forEach((row) => {
    responseMap.set(String(row.quote_request_id), {
      id: String(row.id),
      receivedAt: String(row.received_at || new Date().toISOString()),
      source: (row.source || 'manual') as QuoteResponseRecord['source'],
      sourceFileName: row.source_file_name ? String(row.source_file_name) : undefined,
      rawText: String(row.raw_text || ''),
      paymentCondition: row.payment_condition ? String(row.payment_condition) : undefined,
      paymentMethod: row.payment_method ? String(row.payment_method) : undefined,
      deliveryDeadline: row.delivery_deadline ? String(row.delivery_deadline) : undefined,
      notes: row.notes ? String(row.notes) : undefined,
      lines: quoteLinesByResponse.get(String(row.id)) || []
    });
  });
  const quoteItemsByRequest = new Map<string, QuoteRequestRecord['items']>();
  quoteItemRows.forEach((row) => {
    const items = quoteItemsByRequest.get(String(row.quote_request_id)) || [];
    items.push({
      productId: String(row.product_id),
      productName: String(row.product_name_snapshot || ''),
      unit: asUnit(row.unit),
      quantity: Number(row.quantity || 0),
      unitPrice: row.unit_price == null ? undefined : Number(row.unit_price),
      notes: row.notes ? String(row.notes) : undefined
    });
    quoteItemsByRequest.set(String(row.quote_request_id), items);
  });
  const quoteRequests: QuoteRequestRecord[] = quoteRequestRows.map((row) => ({
    id: String(row.id),
    supplierId: String(row.supplier_id),
    orderDate: String(row.order_date),
    createdAt: String(row.created_at || new Date().toISOString()),
    sentAt: row.sent_at ? String(row.sent_at) : undefined,
    status: row.converted_purchase_order_id
      ? 'converted'
      : (row.status || 'sent') as QuoteRequestRecord['status'],
    convertedPurchaseOrderId: row.converted_purchase_order_id ? String(row.converted_purchase_order_id) : undefined,
    message: String(row.message || ''),
    items: quoteItemsByRequest.get(String(row.id)) || [],
    response: responseMap.get(String(row.id))
  }));

  const selectedQuoteLines: Record<string, string> = {};
  selectedQuoteRows.forEach((row) => {
    selectedQuoteLines[String(row.product_id)] = String(row.response_line_id);
  });
  const latestDemandRow = [...weeklyDemandRows]
    .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))[0];
  const weeklyDemand = latestDemandRow
    ? {
        id: String(latestDemandRow.id),
        orderDate: String(latestDemandRow.order_date),
        title: String(latestDemandRow.title || 'Pedido da Semana'),
        status: (latestDemandRow.status || 'draft') as 'draft' | 'sent' | 'received' | 'closed',
        generatedBy: latestDemandRow.generated_by ? String(latestDemandRow.generated_by) : undefined,
        updatedAt: String(latestDemandRow.updated_at || new Date().toISOString()),
        items: weeklyDemandItemRows
          .filter((row) => String(row.demand_id) === String(latestDemandRow.id))
          .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0))
          .map((row) => {
            const item: NonNullable<AppDatabase['weeklyDemand']>['items'][number] = {
              productId: String(row.product_id),
              productName: String(row.product_name_snapshot || ''),
              category: String(row.category_snapshot || 'Geral'),
              unit: asUnit(row.unit),
              selected: true,
              requestedAt: row.requested_at ? String(row.requested_at) : undefined,
              requestedQuantity: row.desired_quantity == null ? undefined : Number(row.desired_quantity),
              desiredQuantity: row.desired_quantity == null ? undefined : Number(row.desired_quantity),
              lastPurchasedQuantity: row.last_purchased_quantity == null ? undefined : Number(row.last_purchased_quantity),
              supplierId: row.supplier_id ? String(row.supplier_id) : undefined,
              requesterId: row.requester_id ? String(row.requester_id) : undefined,
              requesterName: row.requester_name_snapshot ? String(row.requester_name_snapshot) : undefined,
              buyerId: row.buyer_id ? String(row.buyer_id) : undefined,
              notes: row.notes ? String(row.notes) : undefined
            };
            // Se a coluna ainda não existe em uma base antiga, não incluímos a
            // propriedade. Isso permite que a mesclagem preserve o preço local.
            // Quando a coluna existe e está NULL, incluímos undefined para
            // respeitar uma limpeza intencional feita pelo usuário.
            if (Object.prototype.hasOwnProperty.call(row, 'current_price')) {
              item.currentPrice = row.current_price == null ? undefined : Number(row.current_price);
            }
            return item;
          })
      }
    : undefined;
  const activeSuppliers = supplierRows
    .filter((row) => !row.archived_at)
    .map((row) => supplierMap.get(String(row.id))!)
    .filter(Boolean);
  const archivedSuppliers = supplierRows
    .filter((row) => Boolean(row.archived_at))
    .map((row) => supplierMap.get(String(row.id))!)
    .filter(Boolean);
  const takeatNfeImports: TakeatNfeImportRecord[] | undefined = takeatNfeImportRows?.map((row) => {
    let lines: TakeatNfeImportRecord['lines'] = [];
    if (typeof row.lines_json === 'string') {
      try {
        const parsed = JSON.parse(row.lines_json);
        if (Array.isArray(parsed)) lines = parsed as TakeatNfeImportRecord['lines'];
      } catch {
        lines = [];
      }
    } else if (Array.isArray(row.lines_json)) {
      lines = row.lines_json as TakeatNfeImportRecord['lines'];
    }
    return {
      id: String(row.id),
      takeatNfeId: String(row.takeat_nfe_id),
      restaurantId: String(row.restaurant_id),
      accessKey: String(row.access_key || ''),
      number: row.invoice_number ? String(row.invoice_number) : undefined,
      series: row.invoice_series ? String(row.invoice_series) : undefined,
      issuedAt: String(row.issued_at),
      receivedAt: row.received_at ? String(row.received_at) : undefined,
      supplierName: String(row.supplier_name || ''),
      supplierDocument: row.supplier_document ? String(row.supplier_document) : undefined,
      supplierId: row.supplier_id ? String(row.supplier_id) : undefined,
      totalAmount: Number(row.total_amount || 0),
      status: (row.status || 'pending_review') as TakeatNfeImportRecord['status'],
      resolutionType: row.resolution_type === 'regularization' ? 'regularization' : row.resolution_type === 'purchase_order' ? 'purchase_order' : undefined,
      purchaseOrderId: row.purchase_order_id ? String(row.purchase_order_id) : undefined,
      regularizationReasonCode: row.regularization_reason_code ? String(row.regularization_reason_code) : undefined,
      regularizationReason: row.regularization_reason ? String(row.regularization_reason) : undefined,
      buyerId: row.buyer_id ? String(row.buyer_id) : undefined,
      buyerName: row.buyer_name_snapshot ? String(row.buyer_name_snapshot) : undefined,
      lines,
      importedAt: String(row.imported_at || row.created_at || new Date().toISOString()),
      importedBy: row.imported_by ? String(row.imported_by) : undefined,
      detailsFetchedAt: row.details_fetched_at ? String(row.details_fetched_at) : undefined,
      notes: row.notes ? String(row.notes) : undefined
    };
  });

  return {
    products,
    suppliers: activeSuppliers,
    archivedSuppliers,
    supplierProductLinks: links,
    pendingProductSuggestions,
    purchaseOrders,
    ...(purchaseReceipts === undefined ? {} : { purchaseReceipts }),
    ...(inventoryMovements === undefined ? {} : { inventoryMovements }),
    ...(inventoryCounts === undefined ? {} : { inventoryCounts }),
    ...(takeatNfeImports === undefined ? {} : { takeatNfeImports }),
    quoteHistory: quoteHistoryRows.map((row) => ({
      id: String(row.id),
      productId: String(row.product_id),
      supplierId: String(row.supplier_id),
      date: String(row.quote_date),
      unit: asUnit(row.unit),
      quantity: row.quantity == null ? undefined : Number(row.quantity),
      price: row.price == null ? undefined : Number(row.price),
      notes: row.notes ? String(row.notes) : undefined,
      source: row.source === 'imported' ? 'imported' : 'manual'
    }) as QuoteHistoryEntry),
    quoteRequests,
    selectedQuoteLines,
    weeklyDemand
  };
}

export async function saveDatabaseToSupabase(
  database: AppDatabase,
  userId: string,
  role: 'admin' | 'manager' | 'coordinator' = 'admin'
): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  const cloudUserId = toNullableUuid(userId);

  const suppliers = [
    ...database.suppliers.map((supplier) => ({ supplier, archivedAt: null })),
    ...(database.archivedSuppliers || []).map((supplier) => ({ supplier, archivedAt: new Date().toISOString() }))
  ];
  await upsertSupplierRowsCompat(client, suppliers.map(({ supplier, archivedAt }) => ({
    id: supplier.id,
    name: supplier.name,
    tax_document: supplier.taxDocument || null,
    contact_name: supplier.contactName || null,
    email: supplier.email || null,
    phone: supplier.phone || null,
    payment_condition: supplier.paymentCondition || null,
    payment_method: supplier.paymentMethod || null,
    delivery_deadline: supplier.deliveryDeadline || null,
    archived_at: archivedAt,
    updated_by: cloudUserId
  })));

  await upsertProductRowsCompat(client, database.products.map((product) => ({
    id: product.id,
    name: product.name,
    category: product.category,
    unit: product.unit,
    takeat_sku: product.takeatSku || null,
    takeat_barcode: product.takeatBarcode || null,
    item_type: product.itemType || 'product',
    parent_product_id: product.parentProductId || null,
    inventory_only: product.inventoryOnly === true,
    default_supplier_id: product.defaultSupplierId || product.supplierIds[0] || null,
    updated_by: cloudUserId
  })));

  await upsertInBatches(client, 'supplier_product_links', database.supplierProductLinks.map((link) => ({
    id: link.id,
    product_id: link.productId,
    supplier_id: link.supplierId,
    linked_at: link.linkedAt,
    source: link.source,
    linked_by: cloudUserId
  })));

  await upsertInBatches(client, 'pending_product_suggestions', database.pendingProductSuggestions.map((suggestion) => ({
    id: suggestion.id,
    name: suggestion.name,
    category: suggestion.category,
    unit: suggestion.unit,
    created_at: suggestion.createdAt,
    submitted_by_role: suggestion.submittedBy === 'buyer' ? 'admin' : 'manager',
    submitted_by: cloudUserId
  })));
  const suggestionIds = new Set(database.pendingProductSuggestions.map((suggestion) => suggestion.id));
  const suggestionSupplierLinks = database.pendingProductSuggestions.flatMap((suggestion) => suggestion.supplierIds.map((supplierId) => ({
    suggestion_id: suggestion.id,
    supplier_id: supplierId
  })));
  await upsertInBatches(client, 'pending_product_suggestion_suppliers', suggestionSupplierLinks);
  const existingSuggestions = await selectAllPaged<{ id: string }>(client, 'pending_product_suggestions', 'id');
  const staleSuggestions = findStaleIds(
    existingSuggestions.map((row) => row.id),
    Array.from(suggestionIds)
  );
  if (staleSuggestions.length > 0) {
    const { error: deleteSuggestionsError } = await client
      .from('pending_product_suggestions')
      .delete()
      .in('id', staleSuggestions);
    if (deleteSuggestionsError) throw deleteSuggestionsError;
  }

  const purchaseOrderRows = database.purchaseOrders.map((order) => buildPurchaseOrderCloudRow(order, userId));
  await upsertPurchaseOrderRowsCompat(client, purchaseOrderRows);
  const purchaseOrderItemRows = database.purchaseOrders.flatMap(buildPurchaseOrderItemCloudRows);
  await upsertInBatches(client, 'purchase_order_items', purchaseOrderItemRows);

  const receiptRows = (database.purchaseReceipts || []).map((receipt) => ({
    id: receipt.id,
    purchase_order_id: receipt.purchaseOrderId,
    received_date: receipt.receivedDate,
    received_at: receipt.receivedAt,
    confirmed_by: toNullableUuid(receipt.confirmedBy),
    confirmed_by_name_snapshot: receipt.confirmedByName || null,
    notes: receipt.notes || null
  }));
  await upsertInBatches(client, 'purchase_receipts', receiptRows);
  const receiptItemRows = (database.purchaseReceipts || []).flatMap((receipt) => receipt.items.map((item, index) => ({
    id: `${receipt.id}_${item.productId}_${index}`,
    receipt_id: receipt.id,
    purchase_order_item_id: item.purchaseOrderItemId || null,
    order_product_id: item.orderProductId || null,
    order_quantity_received: item.orderQuantityReceived ?? null,
    order_conversion_factor: item.orderConversionFactor ?? null,
    stock_quantity_received: item.stockQuantityReceived ?? null,
    stock_unit: item.stockUnit ?? null,
    stock_conversion_factor: item.stockConversionFactor ?? null,
    received_stock_unit_price: item.receivedStockUnitPrice ?? null,
    received_line_total: item.receivedLineTotal ?? null,
    product_id: item.productId,
    product_name_snapshot: item.productName,
    unit: item.unit,
    quantity_ordered: item.quantityOrdered,
    quantity_received: item.quantityReceived,
    ordered_unit_price: item.orderedUnitPrice ?? null,
    received_unit_price: item.receivedUnitPrice ?? null,
    notes: item.notes || null
  })));
  await upsertInBatches(client, 'purchase_receipt_items', receiptItemRows);
  await deleteByIdsNotIn(client, 'purchase_receipt_items', 'id', receiptItemRows.map((row) => row.id), { allowEmpty: true });
  await deleteByIdsNotIn(client, 'purchase_receipts', 'id', receiptRows.map((row) => row.id), { allowEmpty: true });

  const inventoryMovementRows = (database.inventoryMovements || []).map((movement) => ({
    id: movement.id,
    product_id: movement.productId,
    product_name_snapshot: movement.productName,
    unit: movement.unit,
    movement_type: movement.movementType,
    quantity_delta: movement.quantityDelta,
    unit_cost: movement.unitCost ?? null,
    movement_date: movement.movementDate,
    reference_id: movement.referenceId || null,
    destination: movement.destination || null,
    reason: movement.reason || null,
    notes: movement.notes || null,
    created_by: toNullableUuid(movement.createdBy),
    created_by_name_snapshot: movement.createdByName || null
  }));
  await upsertInventoryMovementRowsCompat(client, inventoryMovementRows);
  await deleteByIdsNotIn(client, 'inventory_movements', 'id', inventoryMovementRows.map((row) => row.id), { allowEmpty: true });

  const inventoryCountRows = (database.inventoryCounts || []).map((count) => ({
    id: count.id,
    counted_date: count.countedDate,
    counted_at: count.countedAt,
    counted_by: toNullableUuid(count.countedBy),
    counted_by_name_snapshot: count.countedByName || null,
    notes: count.notes || null
  }));
  await upsertInBatches(client, 'inventory_counts', inventoryCountRows);
  const inventoryCountItemRows = (database.inventoryCounts || []).flatMap((count) => count.items.map((item, index) => ({
    id: `${count.id}_${item.productId}_${index}`,
    inventory_count_id: count.id,
    product_id: item.productId,
    product_name_snapshot: item.productName,
    unit: item.unit,
    system_quantity: item.systemQuantity,
    counted_quantity: item.countedQuantity,
    adjustment_quantity: item.adjustmentQuantity,
    notes: item.notes || null
  })));
  await upsertInBatches(client, 'inventory_count_items', inventoryCountItemRows);
  await deleteByIdsNotIn(client, 'inventory_count_items', 'id', inventoryCountItemRows.map((row) => row.id), { allowEmpty: true });
  await deleteByIdsNotIn(client, 'inventory_counts', 'id', inventoryCountRows.map((row) => row.id), { allowEmpty: true });

  const takeatNfeRows = (database.takeatNfeImports || []).map((record) => ({
    id: record.id,
    takeat_nfe_id: record.takeatNfeId,
    restaurant_id: record.restaurantId,
    access_key: record.accessKey,
    invoice_number: record.number || null,
    invoice_series: record.series || null,
    issued_at: record.issuedAt,
    received_at: record.receivedAt || null,
    supplier_name: record.supplierName,
    supplier_document: record.supplierDocument || null,
    supplier_id: record.supplierId || null,
    total_amount: record.totalAmount,
    status: record.status,
    resolution_type: record.resolutionType || null,
    purchase_order_id: record.purchaseOrderId || null,
    regularization_reason_code: record.regularizationReasonCode || null,
    regularization_reason: record.regularizationReason || null,
    buyer_id: toNullableUuid(record.buyerId),
    buyer_name_snapshot: record.buyerName || null,
    lines_json: JSON.stringify(record.lines || []),
    imported_at: record.importedAt,
    imported_by: toNullableUuid(record.importedBy),
    details_fetched_at: record.detailsFetchedAt || null,
    notes: record.notes || null
  }));
  await upsertTakeatNfeRowsCompat(client, takeatNfeRows);

  const historyRows = database.products.flatMap((product) => product.history
    .filter((entry) => entry.supplierId)
    .map((entry) => ({
      id: entry.id,
      product_id: product.id,
      purchase_order_id: entry.purchaseOrderId || null,
      supplier_id: entry.supplierId,
      purchase_date: entry.date,
      week_label: entry.weekLabel,
      quantity_requested: entry.quantityRequested ?? null,
      quantity_bought: entry.quantityBought ?? null,
      price_paid: entry.pricePaid ?? null,
      requester_id: toNullableUuid(entry.requesterId),
      requester_name_snapshot: entry.requesterName || null,
      buyer_id: toNullableUuid(entry.buyerId),
      buyer_name_snapshot: entry.buyerName || null
    })));
  await upsertInBatches(client, 'purchase_history', historyRows);

  if (database.weeklyDemand) {
    const demand = database.weeklyDemand;
    await upsertInBatches(client, 'weekly_demands', [{
      id: demand.id,
      order_date: demand.orderDate,
      title: demand.title,
      status: demand.status,
      generated_by: toNullableUuid(demand.generatedBy) || cloudUserId,
      updated_at: demand.updatedAt
    }]);
    const demandItemIds = buildStableChildIds(demand.id, demand.items.map((item) => item.productId));
    const demandItemRows = demand.items.map((item, index) => ({
      id: demandItemIds[index],
      demand_id: demand.id,
      product_id: item.productId,
      product_name_snapshot: item.productName,
      category_snapshot: item.category,
      unit: item.unit,
      desired_quantity: item.desiredQuantity ?? null,
      last_purchased_quantity: item.lastPurchasedQuantity ?? null,
      requested_at: item.requestedAt || new Date().toISOString(),
      current_price: item.currentPrice ?? null,
      supplier_id: item.supplierId || null,
      requester_id: toNullableUuid(item.requesterId),
      requester_name_snapshot: item.requesterName || null,
      buyer_id: toNullableUuid(item.buyerId),
      buyer_name_snapshot: item.buyerName || null,
      notes: item.notes || null,
      sort_order: index
    }));
    try {
      await upsertInBatches(client, 'weekly_demand_items', demandItemRows);
    } catch (error) {
      const message = normalizeError(error).message.toLowerCase();
      const optionalColumnMissing = message.includes('buyer_id') || message.includes('buyer_name_snapshot') || message.includes('requester_id') || message.includes('requester_name_snapshot') || message.includes('requested_at') || message.includes('current_price') || message.includes('supplier_id');
      if (!optionalColumnMissing) throw error;
      await upsertInBatches(client, 'weekly_demand_items', demandItemRows.map(({ current_price: _price, supplier_id: _supplier, requested_at: _requestedAt, requester_id: _requester, requester_name_snapshot: _requesterName, buyer_id: _buyer, buyer_name_snapshot: _buyerName, ...legacyRow }) => legacyRow));
    }
    const { data: existingDemandItems, error: existingDemandItemsError } = await client
      .from('weekly_demand_items')
      .select('id')
      .eq('demand_id', demand.id);
    if (existingDemandItemsError) throw existingDemandItemsError;
    const desiredDemandItemIds = new Set(demandItemRows.map((item) => item.id));
    const staleDemandItemIds = ((existingDemandItems || []) as Array<{ id: string }>)
      .map((item) => item.id)
      .filter((id) => !desiredDemandItemIds.has(id));
    if (staleDemandItemIds.length > 0) {
      const { error: staleDemandError } = await client
        .from('weekly_demand_items')
        .delete()
        .eq('demand_id', demand.id)
        .in('id', staleDemandItemIds);
      if (staleDemandError) throw staleDemandError;
    }
  }

  await upsertInBatches(client, 'quote_history', database.quoteHistory.map((entry) => ({
    id: entry.id,
    product_id: entry.productId,
    supplier_id: entry.supplierId,
    quote_date: entry.date,
    unit: entry.unit,
    quantity: entry.quantity ?? null,
    price: entry.price ?? null,
    notes: entry.notes || null,
    source: entry.source
  })));

  await upsertInBatches(client, 'quote_requests', database.quoteRequests.map((request) => buildQuoteRequestCloudRow(request, cloudUserId || undefined)));
  const quoteRequestItemRows = database.quoteRequests.flatMap(buildQuoteRequestItemCloudRows);
  try {
    await upsertInBatches(client, 'quote_request_items', quoteRequestItemRows);
  } catch (error) {
    // Bases antigas podem ainda não ter a coluna de preço. Preserva a cotação
    // e os demais campos até que a migração seja aplicada, sem quebrar o app.
    if (!normalizeError(error).message.toLowerCase().includes('unit_price')) throw error;
    await upsertInBatches(client, 'quote_request_items', quoteRequestItemRows.map(({ unit_price: _unitPrice, ...row }) => row));
  }
  const responses = database.quoteRequests.filter((request) => request.response).map((request) => ({ request, response: request.response! }));
  await upsertInBatches(client, 'quote_responses', responses.map(({ request, response }) => ({
    id: response.id,
    quote_request_id: request.id,
    received_at: response.receivedAt,
    source: response.source,
    source_file_name: response.sourceFileName || null,
    raw_text: response.rawText || '',
    payment_condition: response.paymentCondition || null,
    payment_method: response.paymentMethod || null,
    delivery_deadline: response.deliveryDeadline || null,
    notes: response.notes || null,
    received_by: cloudUserId
  })));
  await upsertInBatches(client, 'quote_response_lines', responses.flatMap(({ response }) => response.lines.map((line) => ({
    id: line.id,
    response_id: response.id,
    product_id: line.productId || null,
    product_name: line.productName,
    unit: line.unit,
    requested_quantity: line.requestedQuantity ?? null,
    quoted_quantity: line.quotedQuantity ?? null,
    unit_price: line.unitPrice ?? null,
    total_price: line.totalPrice ?? null,
    notes: line.notes || null,
    quoted: line.quoted,
    match_status: line.matchStatus,
    confidence: line.confidence
  }))));
  await upsertInBatches(client, 'selected_quote_lines', Object.entries(database.selectedQuoteLines).map(([productId, lineId]) => ({
    product_id: productId,
    response_line_id: lineId,
      selected_by: cloudUserId
  })));

  // Pedidos não são substituídos por um snapshot parcial. A exclusão de compra
  // ocorre somente pela ação explícita do usuário, via helper acima. Fornecedores
  // e produtos também não são hard-deletados, preservando auditoria.
  // Cotações não são removidas pela ausência em um snapshot: outro cliente pode
  // ainda não ter recebido o evento Realtime e apagaria registros válidos.
  // Exclusões reais usam deleteQuoteRequestFromSupabase por ID.
  await deleteByIdsNotIn(client, 'quote_history', 'id', database.quoteHistory.map((entry) => entry.id));
}
