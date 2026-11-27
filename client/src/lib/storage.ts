import {
  AppDatabase,
  InventoryCountRecord,
  InventoryMovementRecord,
  PendingProductSuggestion,
  Product,
  ProductSuggestionExport,
  PurchaseHistoryEntry,
  PurchaseOrderRecord,
  PurchaseOrderReceiptStatus,
  PurchaseOrderSource,
  PurchaseReceiptItem,
  PurchaseReceiptRecord,
  QuoteHistoryEntry,
  QuoteRequestItem,
  QuoteRequestRecord,
  QuoteResponseRecord,
  Supplier,
  SupplierProductLink,
  UnitOfMeasure,
  WeeklyOrderExport,
  WeeklyOrderSelectionItem
} from '../types';
import { HISTORICAL_SUPPLIER_NAMES } from './historicalSuppliers';
import { IMPORTED_MASTER_PRODUCTS, IMPORTED_SUPPLIERS } from './importedMasterData';
import { queueCloudDatabaseSync } from './cloudDatabase';

const STORAGE_KEY = 'lista_compras_db_v1';
const IMPORTED_DATA_VERSION = 'master-catalog-2026-09-28-v4-categorized';

/** Fator conhecido para converter uma quantidade da unidade informada para outra. */
export function getUnitConversionFactor(
  fromUnit: UnitOfMeasure,
  toUnit: UnitOfMeasure
): number | undefined {
  if (fromUnit === toUnit) return 1;
  const volumeScale: Partial<Record<UnitOfMeasure, number>> = { ML: 1, L: 1000, LT: 1000 };
  const fromScale = volumeScale[fromUnit];
  const toScale = volumeScale[toUnit];
  if (fromScale !== undefined && toScale !== undefined) return fromScale / toScale;
  return undefined;
}

/** Recalcula o preço unitário sem alterar o total fiscal recebido na linha. */
export function calculateUnitPriceFromLineTotal(lineTotal: number, quantity: number): number | undefined {
  if (!Number.isFinite(lineTotal) || lineTotal < 0 || !Number.isFinite(quantity) || quantity <= 0) return undefined;
  const unitPrice = lineTotal / quantity;
  return Number.isFinite(unitPrice) ? unitPrice : undefined;
}

function normalizePurchaseOrderReceiptStatus(
  status: unknown,
  order: PurchaseOrderRecord,
  receipts: PurchaseReceiptRecord[]
): PurchaseOrderReceiptStatus {
  const orderReceipts = receipts.filter((receipt) => receipt.purchaseOrderId === order.id);
  if (orderReceipts.length === 0) {
    if (status === 'pending' || status === 'partially_received' || status === 'received' || status === 'not_tracked') {
      return status;
    }
    return 'not_tracked';
  }
  return getReceiptStatusFromLineQuantities(order, getReceivedLineQuantitiesFromReceipts(order, orderReceipts));
}

function getReceivedQuantities(receipts: PurchaseReceiptRecord[]): Map<string, number> {
  const quantities = new Map<string, number>();
  receipts.forEach((receipt) => receipt.items.forEach((item) => {
    const productId = item.orderProductId || item.productId;
    const quantity = item.orderQuantityReceived ?? item.quantityReceived;
    quantities.set(productId, (quantities.get(productId) || 0) + Math.max(0, quantity || 0));
  }));
  return quantities;
}

export function getPurchaseOrderLineIds(order: { id: string; items: Array<{ productId: string; lineId?: string }> }): string[] {
  const occurrences = new Map<string, number>();
  const usedIds = new Set<string>();
  return order.items.map((item, index) => {
    const base = `${order.id}_${item.productId}`;
    const occurrence = occurrences.get(base) || 0;
    occurrences.set(base, occurrence + 1);
    const proposed = item.lineId || (occurrence === 0 ? base : `${base}_${occurrence}`);
    const lineId = usedIds.has(proposed) ? `${proposed}_dup_${index}` : proposed;
    usedIds.add(lineId);
    return lineId;
  });
}

function getReceivedLineQuantitiesFromReceipts(
  order: PurchaseOrderRecord,
  receipts: PurchaseReceiptRecord[]
): Map<string, number> {
  const lineIds = getPurchaseOrderLineIds(order);
  const receivedByLine = new Map<string, number>();
  const legacyByProduct = new Map<string, number>();
  receipts.filter((receipt) => receipt.purchaseOrderId === order.id).forEach((receipt) => receipt.items.forEach((item) => {
    const quantity = item.orderQuantityReceived ?? item.quantityReceived;
    if (item.purchaseOrderItemId) {
      receivedByLine.set(item.purchaseOrderItemId, (receivedByLine.get(item.purchaseOrderItemId) || 0) + Math.max(0, quantity || 0));
    } else {
      const productId = item.orderProductId || item.productId;
      legacyByProduct.set(productId, (legacyByProduct.get(productId) || 0) + Math.max(0, quantity || 0));
    }
  }));

  const productIds = new Set(order.items.map((item) => item.productId));
  productIds.forEach((productId) => {
    let legacyRemaining = legacyByProduct.get(productId) || 0;
    order.items.forEach((item, index) => {
      if (item.productId !== productId || legacyRemaining <= 0) return;
      const lineId = lineIds[index];
      const explicitReceived = receivedByLine.get(lineId) || 0;
      const allocated = Math.min(legacyRemaining, Math.max(0, item.quantityBought - explicitReceived));
      if (allocated > 0) receivedByLine.set(lineId, explicitReceived + allocated);
      legacyRemaining -= allocated;
    });
  });
  return new Map(lineIds.map((lineId) => [lineId, receivedByLine.get(lineId) || 0]));
}

function getReceiptStatusFromLineQuantities(
  order: PurchaseOrderRecord,
  receivedByLine: Map<string, number>
): PurchaseOrderReceiptStatus {
  if (order.items.length === 0) return 'pending';
  const lineIds = getPurchaseOrderLineIds(order);
  let receivedAny = false;
  let allReceived = true;
  order.items.forEach((item, index) => {
    const received = receivedByLine.get(lineIds[index]) || 0;
    receivedAny ||= received > 0;
    if (received + 0.000001 < item.quantityBought) allReceived = false;
  });
  if (allReceived) return 'received';
  return receivedAny ? 'partially_received' : 'pending';
}

/** Quantidade recebida por linha; recibos legados sem ID de linha são distribuídos em ordem. */
export function getPurchaseOrderLineReceivedQuantities(
  db: AppDatabase,
  order: PurchaseOrderRecord
): Map<string, number> {
  return getReceivedLineQuantitiesFromReceipts(order, (db.purchaseReceipts || []).filter((receipt) => receipt.purchaseOrderId === order.id));
}

/** Indica se existe quantidade recebida que já possa ter abastecido o estoque. */
export function hasPurchaseOrderReceiptActivity(db: AppDatabase, order: PurchaseOrderRecord): boolean {
  const receipts = (db.purchaseReceipts || []).filter((receipt) => receipt.purchaseOrderId === order.id);
  if (receipts.some((receipt) => receipt.items.some((item) => Number(item.quantityReceived || 0) > 0))) return true;

  const receiptIds = new Set(receipts.map((receipt) => receipt.id));
  return (db.inventoryMovements || []).some((movement) =>
    movement.movementType === 'purchase_receipt' &&
    Boolean(movement.referenceId && receiptIds.has(movement.referenceId)) &&
    movement.quantityDelta > 0
  );
}

/** Mantém no saldo somente entradas vinculadas a um recebimento de pedido real. */
export function sanitizeInventoryRecords(input: {
  purchaseOrders: PurchaseOrderRecord[];
  purchaseReceipts?: PurchaseReceiptRecord[];
  inventoryMovements?: InventoryMovementRecord[];
}): Pick<AppDatabase, 'purchaseReceipts' | 'inventoryMovements'> {
  const orderIds = new Set(input.purchaseOrders.map((order) => order.id));
  const purchaseReceipts = (input.purchaseReceipts || [])
    .filter((receipt) => orderIds.has(receipt.purchaseOrderId));
  const receiptIds = new Set(purchaseReceipts.map((receipt) => receipt.id));
  const receiptProducts = new Map<string, Set<string>>(
    purchaseReceipts.map((receipt) => [receipt.id, new Set(receipt.items.map((item) => item.productId))])
  );
  const inventoryMovements = (input.inventoryMovements || []).filter((movement) => {
    if (movement.movementType !== 'purchase_receipt') return true;
    const receiptId = movement.referenceId || '';
    return receiptIds.has(receiptId) && Boolean(receiptProducts.get(receiptId)?.has(movement.productId));
  });
  return { purchaseReceipts, inventoryMovements };
}

export const DEFAULT_CATEGORIES = [
  'Geral',
  'Limpeza',
  'Bebidas',
  'Chocolates',
  'Preparos',
  'Hortifrúti',
  'Molhos, Condimentos e Conservas',
  'Corantes e Decoração',
  'Escritório',
  'Laticínios',
  'Proteínas',
  'Farinhas',
  'Embalagens'
];

/** Colapsa linhas repetidas do mesmo produto sem descartar vínculos ou histórico. */
function deduplicateProductsById(products: Product[]): Product[] {
  const byId = new Map<string, Product>();
  for (const product of products) {
    const existing = byId.get(product.id);
    if (!existing) {
      byId.set(product.id, product);
      continue;
    }
    const historyById = new Map<string, PurchaseHistoryEntry>();
    [...existing.history, ...product.history].forEach((entry) => historyById.set(entry.id, entry));
    byId.set(product.id, {
      ...product,
      ...existing,
      supplierIds: Array.from(new Set([...existing.supplierIds, ...product.supplierIds])),
      defaultSupplierId: existing.defaultSupplierId || product.defaultSupplierId,
      takeatSku: existing.takeatSku || product.takeatSku,
      takeatBarcode: existing.takeatBarcode || product.takeatBarcode,
      parentProductId: existing.parentProductId || product.parentProductId,
      history: Array.from(historyById.values())
    });
  }
  return Array.from(byId.values());
}

export const INITIAL_SUPPLIERS: Supplier[] = [
  { id: 'sup_1', name: 'Distribuidora Ceasa Sul' },
  { id: 'sup_2', name: 'Atacadão da Limpeza' },
  { id: 'sup_3', name: 'PackMaster Embalagens' },
  { id: 'sup_4', name: 'Laticínios & Bebidas Real' },
  ...HISTORICAL_SUPPLIER_NAMES.map((name, index) => ({ id: `sup_import_${index}`, name }))
];

export const INITIAL_PRODUCTS: Product[] = [
  {
    id: 'prod_1',
    name: 'Tomate Italiano',
    category: 'Hortifrúti',
    unit: 'KG',
    supplierIds: ['sup_1'],
    history: []
  },
  {
    id: 'prod_2',
    name: 'Cebola Roxa Especial',
    category: 'Hortifrúti',
    unit: 'KG',
    supplierIds: ['sup_1'],
    history: []
  },
  {
    id: 'prod_3',
    name: 'Batata Inglesa Lavada',
    category: 'Hortifrúti',
    unit: 'KG',
    supplierIds: ['sup_1'],
    history: []
  },
  {
    id: 'prod_4',
    name: 'Detergente Neutro 5L',
    category: 'Limpeza & Higiene',
    unit: 'FD',
    supplierIds: ['sup_2'],
    history: []
  },
  {
    id: 'prod_5',
    name: 'Água Sanitária 5L',
    category: 'Limpeza & Higiene',
    unit: 'FD',
    supplierIds: ['sup_2'],
    history: []
  },
  {
    id: 'prod_6',
    name: 'Papel Toalha Interfolhado 1000 fls',
    category: 'Limpeza & Higiene',
    unit: 'CX',
    supplierIds: ['sup_2'],
    history: []
  },
  {
    id: 'prod_7',
    name: 'Sacola Plástica Reforçada 40x50',
    category: 'Embalagens & Descartáveis',
    unit: 'FD',
    supplierIds: ['sup_3'],
    history: []
  },
  {
    id: 'prod_8',
    name: 'Bobina Plástica Picotada 2kg',
    category: 'Embalagens & Descartáveis',
    unit: 'CX',
    supplierIds: ['sup_3'],
    history: []
  },
  {
    id: 'prod_9',
    name: 'Óleo de Soja 900ml',
    category: 'Mercearia & Secos',
    unit: 'CX',
    supplierIds: ['sup_1'],
    history: []
  },
  {
    id: 'prod_10',
    name: 'Arroz Tipo 1 - Fardo 6x5kg',
    category: 'Mercearia & Secos',
    unit: 'FD',
    supplierIds: ['sup_1'],
    history: []
  },
  {
    id: 'prod_11',
    name: 'Leite Integral UHT 1L',
    category: 'Bebidas & Laticínios',
    unit: 'CX',
    supplierIds: ['sup_4'],
    history: []
  }
];

export function normalizeDatabase(input: Partial<AppDatabase>): AppDatabase {
  const products = deduplicateProductsById((input.products || IMPORTED_MASTER_PRODUCTS).map((product) => ({
    ...product,
    itemType: product.itemType === 'subproduct' ? 'subproduct' as const : 'product' as const,
    parentProductId: product.parentProductId?.trim() || undefined,
    inventoryOnly: product.inventoryOnly === true,
    takeatSku: product.takeatSku?.trim() || undefined,
    takeatBarcode: product.takeatBarcode?.trim() || undefined,
    supplierIds: product.supplierIds || (product.defaultSupplierId ? [product.defaultSupplierId] : []),
    history: (product.history || []).map((entry) => ({ ...entry }))
  })));
  const supplierProductLinks = input.supplierProductLinks || products.flatMap((product) =>
    product.supplierIds.map((supplierId) => ({
      id: `link_${product.id}_${supplierId}`,
      productId: product.id,
      supplierId,
      linkedAt: new Date().toISOString(),
      source: 'purchase' as const
    }))
  );
  const normalizeSupplier = (supplier: Supplier): Supplier => ({
    ...supplier,
    taxDocument: supplier.taxDocument?.trim() || undefined,
    contactName: supplier.contactName?.trim() || undefined,
    email: supplier.email?.trim() || undefined,
    phone: supplier.phone?.trim() || undefined,
    paymentCondition: supplier.paymentCondition?.trim() || undefined,
    paymentMethod: supplier.paymentMethod?.trim() || undefined,
    deliveryDeadline: supplier.deliveryDeadline?.trim() || undefined
  });
  const suppliers = (input.suppliers || IMPORTED_SUPPLIERS).map(normalizeSupplier);
  const activeSupplierIds = new Set(suppliers.map((supplier) => supplier.id));
  const archivedSuppliers = (input.archivedSuppliers || [])
    .filter((supplier) => !activeSupplierIds.has(supplier.id))
    .map(normalizeSupplier);
  const rawPurchaseOrders = input.purchaseOrders || [];
  const rawReceipts = input.purchaseReceipts || [];
  const purchaseOrders = rawPurchaseOrders.map((order) => {
    const lineIds = getPurchaseOrderLineIds(order);
    const normalizedOrder = {
      ...order,
      items: order.items.map((item, index) => ({ ...item, lineId: lineIds[index] }))
    };
    return {
      ...normalizedOrder,
      orderStatus: order.orderStatus === 'cancelled' ? 'cancelled' as const : 'active' as const,
      cancellationReason: order.orderStatus === 'cancelled' ? order.cancellationReason?.trim() || 'Motivo não informado no registro legado' : undefined,
      cancelledAt: order.orderStatus === 'cancelled' ? order.cancelledAt : undefined,
      cancelledBy: order.orderStatus === 'cancelled' ? order.cancelledBy : undefined,
      cancelledByName: order.orderStatus === 'cancelled' ? order.cancelledByName : undefined,
      receiptStatus: normalizePurchaseOrderReceiptStatus(order.receiptStatus, normalizedOrder, rawReceipts)
    };
  });
  const cancelledPurchaseOrderIds = new Set(
    purchaseOrders.filter((order) => order.orderStatus === 'cancelled').map((order) => order.id)
  );
  const activeProducts = products.map((product) => ({
    ...product,
    history: product.history.filter((entry) => !entry.purchaseOrderId || !cancelledPurchaseOrderIds.has(entry.purchaseOrderId))
  }));
  const sanitizedInventory = sanitizeInventoryRecords({
    purchaseOrders,
    purchaseReceipts: input.purchaseReceipts || [],
    inventoryMovements: input.inventoryMovements || []
  });
  return {
    dataVersion: input.dataVersion || IMPORTED_DATA_VERSION,
    products: activeProducts,
    suppliers,
    archivedSuppliers,
    categories: input.categories || DEFAULT_CATEGORIES,
    pendingProductSuggestions: input.pendingProductSuggestions || [],
    supplierProductLinks,
    quoteHistory: input.quoteHistory || [],
    quoteRequests: (input.quoteRequests || []).map((request) => ({
      ...request,
      items: request.items || [],
      response: request.response
        ? { ...request.response, lines: request.response.lines || [] }
        : undefined
    })),
    selectedQuoteLines: input.selectedQuoteLines || {},
    purchaseOrders,
    purchaseReceipts: sanitizedInventory.purchaseReceipts,
    inventoryMovements: sanitizedInventory.inventoryMovements,
    inventoryCounts: input.inventoryCounts || [],
    takeatNfeImports: input.takeatNfeImports || [],
    weeklyDemand: input.weeklyDemand
  };
}

/**
 * Mantém o snapshot da demanda ativa alinhado com a lista que o usuário vê.
 *
 * A lista dinâmica é editada por meio de currentOrder, enquanto as operações
 * de compras/estoque usam AppDatabase. Sem esta ponte, uma ação posterior
 * (como confirmar um recebimento) poderia salvar um db React antigo e fazer
 * retornar itens que já tinham sido retirados da pendência.
 */
export function withActiveWeeklyDemand(
  db: AppDatabase,
  order: { date: string; items: WeeklyOrderSelectionItem[] },
  generatedBy?: string
): AppDatabase {
  return normalizeDatabase({
    ...db,
    weeklyDemand: {
      id: db.weeklyDemand?.id || 'weekly_demand_active',
      orderDate: order.date,
      title: db.weeklyDemand?.title || `Pedido da Semana - ${order.date}`,
      status: 'draft',
      generatedBy: db.weeklyDemand?.generatedBy || generatedBy,
      updatedAt: new Date().toISOString(),
      items: order.items
    }
  });
}

export function getInventoryBalanceMap(db: AppDatabase): Map<string, number> {
  const balances = new Map<string, number>();
  (db.inventoryMovements || []).forEach((movement) => {
    balances.set(movement.productId, (balances.get(movement.productId) || 0) + movement.quantityDelta);
  });
  return balances;
}

export function getInventoryLastCostMap(db: AppDatabase): Map<string, number> {
  const costs = new Map<string, { date: string; value: number }>();
  (db.inventoryMovements || [])
    .filter((movement) => movement.unitCost !== undefined && movement.quantityDelta > 0)
    .forEach((movement) => {
      const current = costs.get(movement.productId);
      if (!current || movement.movementDate >= current.date) {
        costs.set(movement.productId, { date: movement.movementDate, value: movement.unitCost as number });
      }
    });
  return new Map(Array.from(costs.entries()).map(([productId, value]) => [productId, value.value]));
}

/** Quantidade já recebida, somando todas as conferências do pedido por produto. */
export function getPurchaseOrderReceivedQuantities(
  db: AppDatabase,
  purchaseOrderId: string
): Map<string, number> {
  return getReceivedQuantities((db.purchaseReceipts || []).filter((receipt) => receipt.purchaseOrderId === purchaseOrderId));
}

/** Status derivado do acumulado por item, sem depender de um campo materializado. */
export function getPurchaseOrderReceiptStatus(
  db: AppDatabase,
  order: PurchaseOrderRecord
): PurchaseOrderReceiptStatus {
  if (order.orderStatus === 'cancelled') return 'not_tracked';
  if (order.receiptStatus === 'not_tracked' && !(db.purchaseReceipts || []).some((receipt) => receipt.purchaseOrderId === order.id)) {
    return 'not_tracked';
  }
  return getReceiptStatusFromLineQuantities(order, getPurchaseOrderLineReceivedQuantities(db, order));
}

function createInventoryMovementId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function confirmPurchaseReceipt(
  db: AppDatabase,
  input: {
    purchaseOrder: PurchaseOrderRecord;
    receivedDate: string;
    confirmedBy?: string;
    confirmedByName?: string;
    notes?: string;
    items: PurchaseReceiptItem[];
  }
): { db: AppDatabase; receipt: PurchaseReceiptRecord } {
  if (!input.items.length) throw new Error('Informe pelo menos um item recebido.');
  const lineIds = getPurchaseOrderLineIds(input.purchaseOrder);
  const orderItemMap = new Map(input.purchaseOrder.items.map((item, index) => [lineIds[index], item]));
  const usedFallbackLines = new Set<string>();
  const receiptItems = input.items.map((item) => {
    if (item.purchaseOrderItemId) return item;
    const fallbackIndex = input.purchaseOrder.items.findIndex((orderItem, index) =>
      orderItem.productId === item.productId && !usedFallbackLines.has(lineIds[index])
    );
    if (fallbackIndex < 0) return item;
    const lineId = lineIds[fallbackIndex];
    usedFallbackLines.add(lineId);
    return { ...item, purchaseOrderItemId: lineId };
  });
  const receivedByLine = getPurchaseOrderLineReceivedQuantities(db, input.purchaseOrder);
  const invalid = receiptItems.find((item) => {
    const orderItem = item.purchaseOrderItemId ? orderItemMap.get(item.purchaseOrderItemId) : undefined;
    const alreadyReceived = item.purchaseOrderItemId ? receivedByLine.get(item.purchaseOrderItemId) || 0 : 0;
    const remaining = Math.max(0, (orderItem?.quantityBought || 0) - alreadyReceived);
    const orderProductId = item.orderProductId || item.productId;
    const orderQuantityReceived = item.orderQuantityReceived ?? item.quantityReceived;
    const orderFactor = item.orderConversionFactor ?? 1;
    const stockFactor = item.stockConversionFactor ?? 1;
    const stockQuantity = item.stockQuantityReceived ?? item.quantityReceived;
    const hasValidFactors = Number.isFinite(orderFactor) && orderFactor > 0 &&
      Number.isFinite(stockFactor) && stockFactor > 0 &&
      Math.abs(orderQuantityReceived - item.quantityReceived * orderFactor) < 0.000001 &&
      Math.abs(stockQuantity - item.quantityReceived * stockFactor) < 0.000001;
    return !orderItem || orderItem.productId !== orderProductId || item.quantityReceived < 0 || !Number.isFinite(item.quantityReceived) ||
      !Number.isFinite(orderQuantityReceived) || orderQuantityReceived < 0 || orderQuantityReceived > remaining + 0.000001 ||
      !db.products.some((product) => product.id === item.productId) || !hasValidFactors ||
      (item.quantityReceived > 0 && stockQuantity <= 0);
  });
  if (invalid) {
    const orderItem = invalid.purchaseOrderItemId ? orderItemMap.get(invalid.purchaseOrderItemId) : undefined;
    const alreadyReceived = invalid.purchaseOrderItemId ? receivedByLine.get(invalid.purchaseOrderItemId) || 0 : 0;
    const remaining = Math.max(0, (orderItem?.quantityBought || 0) - alreadyReceived);
    throw new Error(`Quantidade recebida inválida para ${invalid.productName}. Restante disponível: ${remaining} ${orderItem?.unit || invalid.unit}.`);
  }
  if (new Set(receiptItems.map((item) => item.purchaseOrderItemId)).size !== receiptItems.length) {
    throw new Error('Cada linha do recebimento deve corresponder a uma linha diferente do pedido.');
  }
  if (!receiptItems.some((item) => item.quantityReceived > 0)) {
    throw new Error('Informe pelo menos uma quantidade recebida maior que zero.');
  }

  const receivedAt = new Date().toISOString();
  const receipt: PurchaseReceiptRecord = {
    id: createInventoryMovementId('receipt'),
    purchaseOrderId: input.purchaseOrder.id,
    receivedDate: input.receivedDate,
    receivedAt,
    confirmedBy: input.confirmedBy,
    confirmedByName: input.confirmedByName,
    notes: input.notes?.trim() || undefined,
    items: receiptItems.map((item) => ({
      ...item,
      quantityOrdered: orderItemMap.get(item.purchaseOrderItemId || '')?.quantityBought || item.quantityOrdered,
      notes: item.notes?.trim() || undefined
    }))
  };
  const movements: InventoryMovementRecord[] = receiptItems
      .filter((item) => item.quantityReceived > 0)
      .map((item) => ({
        id: createInventoryMovementId('movement'),
        productId: item.productId,
        productName: item.productName,
        unit: item.stockUnit || item.unit,
        movementType: 'purchase_receipt' as const,
        quantityDelta: item.stockQuantityReceived ?? item.quantityReceived,
        unitCost: item.receivedStockUnitPrice ?? item.receivedUnitPrice ?? item.orderedUnitPrice,
      movementDate: input.receivedDate,
      referenceId: receipt.id,
      notes: item.notes || input.notes?.trim() || undefined,
      createdBy: input.confirmedBy,
      createdByName: input.confirmedByName
    }));
  return {
    db: {
      ...db,
      purchaseOrders: db.purchaseOrders.map((order) => {
        if (order.id !== input.purchaseOrder.id) return order;
        const receiptsIncludingCurrent = [...(db.purchaseReceipts || []), receipt];
        const receivedByLine = getReceivedLineQuantitiesFromReceipts(order, receiptsIncludingCurrent);
        return { ...order, receiptStatus: getReceiptStatusFromLineQuantities(order, receivedByLine) };
      }),
      purchaseReceipts: [...(db.purchaseReceipts || []), receipt],
      inventoryMovements: [...(db.inventoryMovements || []), ...movements]
    },
    receipt
  };
}

export function recordManualInventoryIssue(
  db: AppDatabase,
  input: {
    productId: string;
    quantity: number;
    movementDate: string;
    destination: string;
    reason: string;
    notes?: string;
    createdBy?: string;
    createdByName?: string;
  }
): { db: AppDatabase; movement: InventoryMovementRecord } {
  const product = db.products.find((item) => item.id === input.productId);
  if (!product) throw new Error('Selecione um produto válido para a baixa.');
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) throw new Error('Informe uma quantidade maior que zero.');
  if (!input.destination.trim()) throw new Error('Informe o destino do insumo.');
  if (!input.reason.trim()) throw new Error('Informe o motivo da baixa manual.');
  const movement: InventoryMovementRecord = {
    id: createInventoryMovementId('movement'),
    productId: product.id,
    productName: product.name,
    unit: product.unit,
    movementType: 'manual_issue',
    quantityDelta: -input.quantity,
    movementDate: input.movementDate,
    destination: input.destination.trim(),
    reason: input.reason.trim(),
    notes: input.notes?.trim() || undefined,
    createdBy: input.createdBy,
    createdByName: input.createdByName
  };
  return { db: { ...db, inventoryMovements: [...(db.inventoryMovements || []), movement] }, movement };
}

export function recordInventoryCount(
  db: AppDatabase,
  input: {
    productId: string;
    countedQuantity: number;
    countedDate: string;
    notes?: string;
    countedBy?: string;
    countedByName?: string;
  }
): { db: AppDatabase; count: InventoryCountRecord; movement?: InventoryMovementRecord } {
  const product = db.products.find((item) => item.id === input.productId);
  if (!product) throw new Error('Selecione um produto válido para o inventário.');
  if (!Number.isFinite(input.countedQuantity) || input.countedQuantity < 0) throw new Error('Informe uma contagem igual ou maior que zero.');
  const systemQuantity = getInventoryBalanceMap(db).get(product.id) || 0;
  const adjustmentQuantity = input.countedQuantity - systemQuantity;
  const countedAt = new Date().toISOString();
  const count: InventoryCountRecord = {
    id: createInventoryMovementId('count'),
    countedDate: input.countedDate,
    countedAt,
    countedBy: input.countedBy,
    countedByName: input.countedByName,
    notes: input.notes?.trim() || undefined,
    items: [{
      productId: product.id,
      productName: product.name,
      unit: product.unit,
      systemQuantity,
      countedQuantity: input.countedQuantity,
      adjustmentQuantity,
      notes: input.notes?.trim() || undefined
    }]
  };
  const movement: InventoryMovementRecord | undefined = adjustmentQuantity === 0 ? undefined : {
    id: createInventoryMovementId('movement'),
    productId: product.id,
    productName: product.name,
    unit: product.unit,
    movementType: 'inventory_adjustment',
    quantityDelta: adjustmentQuantity,
    movementDate: input.countedDate,
    referenceId: count.id,
    notes: input.notes?.trim() || 'Ajuste de inventário periódico',
    createdBy: input.countedBy,
    createdByName: input.countedByName
  };
  return {
    db: {
      ...db,
      inventoryCounts: [...(db.inventoryCounts || []), count],
      inventoryMovements: movement ? [...(db.inventoryMovements || []), movement] : (db.inventoryMovements || [])
    },
    count,
    movement
  };
}

export function getDatabase(): AppDatabase {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const initial = normalizeDatabase({});
      saveDatabase(initial);
      return initial;
    }
    const parsed = JSON.parse(raw) as Partial<AppDatabase>;
    const legacyProducts = parsed.products || [];
    const isLegacyStarterCatalog =
      !parsed.dataVersion &&
      legacyProducts.length === INITIAL_PRODUCTS.length &&
      legacyProducts.every((product) => /^prod_\d+$/.test(product.id));

    if (isLegacyStarterCatalog) {
      const migrated = normalizeDatabase({
        ...parsed,
        products: IMPORTED_MASTER_PRODUCTS,
        suppliers: IMPORTED_SUPPLIERS,
        categories: DEFAULT_CATEGORIES,
        supplierProductLinks: undefined,
        quoteHistory: []
      });
      saveDatabase(migrated);
      return migrated;
    }

    const isImportedMasterCatalog = legacyProducts.some((product) => product.id.startsWith('prod_master_'));
    const categorizedById = new Map(IMPORTED_MASTER_PRODUCTS.map((product) => [product.id, product.category]));
    const hasStaleImportedCategories = legacyProducts.some(
      (product) => categorizedById.has(product.id) && categorizedById.get(product.id) !== product.category
    );
    if (isImportedMasterCatalog && (parsed.dataVersion !== IMPORTED_DATA_VERSION || hasStaleImportedCategories)) {
      const migrated = normalizeDatabase({
        ...parsed,
        dataVersion: IMPORTED_DATA_VERSION,
        products: legacyProducts.map((product) => ({
          ...product,
          category: categorizedById.get(product.id) || product.category
        })),
        categories: DEFAULT_CATEGORIES
      });
      saveDatabase(migrated);
      return migrated;
    }

    return normalizeDatabase(parsed);
  } catch (err) {
    console.error('Erro ao ler do localStorage, usando valores padrão', err);
    return normalizeDatabase({});
  }
}

export function saveDatabase(db: AppDatabase): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    queueCloudDatabaseSync(db);
  } catch (err) {
    console.error('Erro ao salvar no localStorage', err);
  }
}

/** Persiste um snapshot recebido do Supabase sem reenviá-lo de volta ao cloud. */
export function saveDatabaseLocalOnly(db: AppDatabase): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch (err) {
    console.error('Erro ao salvar snapshot remoto no localStorage', err);
  }
}

/** Remove um fornecedor do cadastro ativo sem apagar compras, cotações ou históricos antigos. */
export function removeSupplierFromCatalog(
  db: AppDatabase,
  supplierId: string
): { db: AppDatabase; supplier?: Supplier } {
  const supplier = db.suppliers.find((item) => item.id === supplierId);
  if (!supplier) return { db };

  const archivedSuppliers = [
    ...(db.archivedSuppliers || []).filter((item) => item.id !== supplierId),
    supplier
  ];
  const selectedLineIds = new Set(
    db.quoteRequests
      .filter((request) => request.supplierId === supplierId)
      .flatMap((request) => request.response?.lines.map((line) => line.id) || [])
  );

  const newDb: AppDatabase = {
    ...db,
    suppliers: db.suppliers.filter((item) => item.id !== supplierId),
    archivedSuppliers,
    products: db.products.map((product) => ({
      ...product,
      supplierIds: product.supplierIds.filter((id) => id !== supplierId),
      defaultSupplierId: product.defaultSupplierId === supplierId ? undefined : product.defaultSupplierId
    })),
    pendingProductSuggestions: db.pendingProductSuggestions
      .map((suggestion) => ({
        ...suggestion,
        supplierIds: suggestion.supplierIds.filter((id) => id !== supplierId)
      }))
      .filter((suggestion) => suggestion.supplierIds.length > 0),
    supplierProductLinks: db.supplierProductLinks.filter((link) => link.supplierId !== supplierId),
    // Cotacoes, compras e historicos permanecem para auditoria; apenas a selecao ativa e limpa.
    selectedQuoteLines: Object.fromEntries(
      Object.entries(db.selectedQuoteLines).filter(([, lineId]) => !selectedLineIds.has(lineId))
    )
  };

  return { db: newDb, supplier };
}

export function createQuoteRequest(
  db: AppDatabase,
  input: Omit<QuoteRequestRecord, 'id' | 'createdAt' | 'sentAt' | 'status'> & { sentAt?: string }
): { db: AppDatabase; quoteRequest: QuoteRequestRecord } {
  const now = new Date().toISOString();
  const quoteRequest: QuoteRequestRecord = {
    ...input,
    id: `quote_request_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now,
    sentAt: input.sentAt || now,
    status: 'sent'
  };
  return {
    db: { ...db, quoteRequests: [...db.quoteRequests, quoteRequest] },
    quoteRequest
  };
}

/**
 * Constrói o espelho da lista de compra que será enviado para um fornecedor.
 * Preço não é critério de inclusão: a cotação inicia a negociação e pode ser
 * criada com todas as linhas ainda sem valor informado.
 */
export function buildQuoteRequestItems(items: WeeklyOrderSelectionItem[]): QuoteRequestItem[] {
  return items
    .filter((item) => item.selected !== false)
    .map((item) => ({
      productId: item.productId,
      productName: item.productName,
      unit: item.unit,
      quantity: item.desiredQuantity && item.desiredQuantity > 0
        ? item.desiredQuantity
        : item.requestedQuantity && item.requestedQuantity > 0
          ? item.requestedQuantity
          : 1,
      ...(item.currentPrice !== undefined ? { unitPrice: item.currentPrice } : {}),
      notes: item.notes?.trim() || undefined
    }));
}

export function saveQuoteResponse(
  db: AppDatabase,
  quoteRequestId: string,
  response: QuoteResponseRecord
): AppDatabase {
  return {
    ...db,
    quoteRequests: db.quoteRequests.map((request) =>
      request.id === quoteRequestId
        ? { ...request, status: 'responded' as const, response }
        : request
    )
  };
}

/** Marca a cotação de origem como consumida pelo pedido final, sem removê-la do histórico. */
export function markQuoteRequestConverted(
  db: AppDatabase,
  quoteRequestId: string,
  purchaseOrderId: string
): AppDatabase {
  return {
    ...db,
    quoteRequests: db.quoteRequests.map((request) =>
      request.id === quoteRequestId
        ? { ...request, status: 'converted' as const, convertedPurchaseOrderId: purchaseOrderId }
        : request
    )
  };
}

/** Atualiza a mensagem de uma cotação já gerada sem alterar seu status ou retorno. */
export function updateQuoteRequestMessage(
  db: AppDatabase,
  quoteRequestId: string,
  message: string
): AppDatabase {
  return {
    ...db,
    quoteRequests: db.quoteRequests.map((request) =>
      request.id === quoteRequestId
        ? { ...request, message }
        : request
    )
  };
}

/** Atualiza todos os campos editáveis de uma cotação já gerada. */
export function updateQuoteRequestItems(
  db: AppDatabase,
  quoteRequestId: string,
  items: QuoteRequestItem[]
): AppDatabase {
  return {
    ...db,
    quoteRequests: db.quoteRequests.map((request) =>
      request.id === quoteRequestId
        ? { ...request, items }
        : request
    )
  };
}

/** Calcula o subtotal de uma linha da cotação sem considerar preço ausente. */
export function calculateQuoteItemTotal(
  item: Pick<QuoteRequestItem, 'quantity' | 'unitPrice'>
): number {
  const quantity = Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 0;
  const unitPrice = item.unitPrice !== undefined && Number.isFinite(item.unitPrice) && item.unitPrice >= 0
    ? item.unitPrice
    : 0;
  const total = quantity * unitPrice;
  return Number.isFinite(total) ? total : 0;
}

/** Calcula o preço unitário editável de uma linha sem arredondar antes da exibição. */
export function calculateQuoteItemUnitPrice(total: number, quantity: number): number | undefined {
  return calculateUnitPriceFromLineTotal(total, quantity);
}

/** Remove uma cotação, incluindo seu retorno reconhecido quando existir. */
export function deleteQuoteRequest(
  db: AppDatabase,
  quoteRequestId: string
): AppDatabase {
  const request = db.quoteRequests.find((item) => item.id === quoteRequestId);
  if (!request) return db;
  const responseLineIds = new Set((request.response?.lines || []).map((line) => line.id));
  const selectedQuoteLines = Object.fromEntries(
    Object.entries(db.selectedQuoteLines).filter(([, lineId]) => !responseLineIds.has(lineId))
  );
  return {
    ...db,
    quoteRequests: db.quoteRequests.filter((item) => item.id !== quoteRequestId),
    selectedQuoteLines
  };
}

/** @deprecated Use deleteQuoteRequest. Mantido para compatibilidade com backups/testes antigos. */
export function deleteQuoteRequestWithoutResponse(
  db: AppDatabase,
  quoteRequestId: string
): AppDatabase {
  return deleteQuoteRequest(db, quoteRequestId);
}

export function sortPurchaseHistory(entries: PurchaseHistoryEntry[]): PurchaseHistoryEntry[] {
  return [...entries].sort((left, right) => {
    const dateOrder = right.date.localeCompare(left.date);
    return dateOrder !== 0 ? dateOrder : right.id.localeCompare(left.id);
  });
}

export function getLastPurchase(product: Product) {
  if (!product.history || product.history.length === 0) return null;
  const orderedHistory = sortPurchaseHistory(product.history);
  const validHistory = orderedHistory.filter((entry) =>
    (entry.quantityBought === undefined || entry.quantityBought > 0) &&
    (entry.pricePaid === undefined || entry.pricePaid >= 0)
  );
  return validHistory[0] || orderedHistory[0];
}

export function getPreviousPurchase(product: Product) {
  if (!product.history || product.history.length < 2) return null;
  const validHistory = sortPurchaseHistory(product.history).filter((entry) =>
    (entry.quantityBought === undefined || entry.quantityBought > 0) &&
    (entry.pricePaid === undefined || entry.pricePaid >= 0)
  );
  return validHistory.length > 1 ? validHistory[1] : null;
}

export function calculatePriceChange(currentPrice?: number, lastPrice?: number): {
  diff: number;
  percentage: number;
  trend: 'up' | 'down' | 'equal' | 'none';
} {
  if (currentPrice === undefined || lastPrice === undefined || lastPrice === 0) {
    return { diff: 0, percentage: 0, trend: 'none' };
  }
  const diff = currentPrice - lastPrice;
  const percentage = (diff / lastPrice) * 100;
  if (Math.abs(percentage) < 0.01) {
    return { diff: 0, percentage: 0, trend: 'equal' };
  }
  return {
    diff,
    percentage,
    trend: diff > 0 ? 'up' : 'down'
  };
}

/**
 * Registra o pedido final depois da cotação e da negociação.
 * A quantidade/preço atuais da tela são tratados como os valores finais,
 * enquanto requestedQuantity preserva o pedido original da gerente.
 */
export function recordFinalPurchase(
  db: AppDatabase,
  order: {
    date: string;
    items: WeeklyOrderSelectionItem[];
    supplierId?: string;
    source?: PurchaseOrderSource;
    takeatNfeImportId?: string;
    regularizationReasonCode?: string;
    regularizationReason?: string;
  }
): { db: AppDatabase; purchaseOrder: PurchaseOrderRecord } {
  if (!order.supplierId) {
    throw new Error('Selecione um fornecedor para registrar esta compra.');
  }

  const supplierItems = order.items.filter((item) => item.supplierId === order.supplierId);
  if (supplierItems.length === 0) {
    throw new Error('A compra precisa ter ao menos um item deste fornecedor.');
  }

  if (order.items.length === 0) {
    throw new Error('O pedido está vazio.');
  }

  const invalidItem = supplierItems.find(
    (item) =>
      !item.supplierId ||
      item.desiredQuantity === undefined ||
      item.desiredQuantity <= 0
  );
  if (invalidItem) {
    throw new Error(`Informe fornecedor e quantidade final para ${invalidItem.productName}.`);
  }

  const missingProduct = supplierItems.find((item) => !db.products.some((product) => product.id === item.productId));
  if (missingProduct) {
    throw new Error(`O produto ${missingProduct.productName} não existe mais no catálogo.`);
  }

  const orderDate = order.date || new Date().toISOString().split('T')[0];
  const dateLabel = orderDate.split('-').reverse().slice(0, 2).join('/');
  const weekLabel = order.source === 'manual'
    ? `Compra manual de ${dateLabel}`
    : order.source === 'operational'
      ? `Lista dinâmica de ${dateLabel}`
      : order.source === 'regularization'
        ? `Regularização de NF-e de ${dateLabel}`
      : `Semana de ${dateLabel}`;
  const purchaseOrderId = `purchase_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const recordedAt = new Date().toISOString();
  const lineIds = getPurchaseOrderLineIds({ id: purchaseOrderId, items: supplierItems });

  const purchaseItems = supplierItems.map((item, index) => ({
    lineId: lineIds[index],
    productId: item.productId,
    productName: item.productName,
    unit: item.unit,
    quantityRequested: item.requestedQuantity ?? item.desiredQuantity,
    quantityBought: item.desiredQuantity as number,
    pricePaid: item.currentPrice,
    supplierId: item.supplierId as string,
    requesterId: item.requesterId,
    requesterName: item.requesterName,
    buyerId: item.buyerId,
    buyerName: item.buyerName,
    notes: item.notes
  }));

  const updatedProducts = db.products.map((product) => {
    const matchingItems = purchaseItems.filter((purchaseItem) => purchaseItem.productId === product.id);
    if (!matchingItems.length) return product;
    const historyEntries = matchingItems.map((item, index) => ({
      id: `${purchaseOrderId}_${item.lineId || `${product.id}_${index}`}_history`,
      date: orderDate,
      weekLabel,
      purchaseOrderId,
      quantityRequested: item.quantityRequested,
      quantityBought: item.quantityBought,
      pricePaid: item.pricePaid,
      supplierId: item.supplierId,
      requesterId: item.requesterId,
      requesterName: item.requesterName,
      buyerId: item.buyerId,
      buyerName: item.buyerName
    }));
    return {
      ...product,
      supplierIds: Array.from(new Set([...(product.supplierIds || []), ...matchingItems.map((item) => item.supplierId)])),
      history: [...(product.history || []), ...historyEntries]
    };
  });

  const updatedLinks = [...db.supplierProductLinks];
  purchaseItems.forEach((item) => {
    if (!updatedLinks.some((link) => link.productId === item.productId && link.supplierId === item.supplierId)) {
      updatedLinks.push({
        id: `link_${item.productId}_${item.supplierId}`,
        productId: item.productId,
        supplierId: item.supplierId,
        linkedAt: recordedAt,
        source: 'purchase'
      });
    }
  });

  const purchaseQuotes: QuoteHistoryEntry[] = purchaseItems.map((item, index) => ({
    id: `${purchaseOrderId}_quote_${item.lineId || `${item.productId}_${index}`}`,
    productId: item.productId,
    supplierId: item.supplierId,
    date: orderDate,
    unit: item.unit,
    quantity: item.quantityBought,
    price: item.pricePaid,
    notes: [
      item.pricePaid === undefined ? 'Compra finalizada sem preço informado' : 'Compra finalizada após negociação',
      item.notes?.trim()
    ].filter(Boolean).join(' | '),
    source: 'manual'
  }));

  const purchaseOrder: PurchaseOrderRecord = {
    id: purchaseOrderId,
    orderDate,
    recordedAt,
    weekLabel,
    supplierId: order.supplierId,
    source: order.source || 'weekly',
    takeatNfeImportId: order.takeatNfeImportId,
    regularizationReasonCode: order.regularizationReasonCode,
    regularizationReason: order.regularizationReason,
    orderStatus: 'active',
    receiptStatus: 'pending',
    totalAmount: purchaseItems.reduce((total, item) => total + item.quantityBought * (item.pricePaid || 0), 0),
    items: purchaseItems
  };

  const newDb: AppDatabase = {
    ...db,
    products: updatedProducts,
    supplierProductLinks: updatedLinks,
    quoteHistory: [...db.quoteHistory, ...purchaseQuotes],
    purchaseOrders: [...db.purchaseOrders, purchaseOrder]
  };

  return { db: newDb, purchaseOrder };
}

/**
 * Ajusta unidade e quantidade de um pedido já registrado, sem trocar produtos
 * nem reescrever o preço negociado. A quantidade já recebida é preservada como
 * limite mínimo; após qualquer recebimento, a unidade fica bloqueada para não
 * misturar medidas diferentes no saldo auditável do estoque.
 */
export function updatePurchaseOrderItems(
  db: AppDatabase,
  purchaseOrderId: string,
  input: Array<{ lineId?: string; productId: string; unit: UnitOfMeasure; quantityBought: number }>
): { db: AppDatabase; purchaseOrder?: PurchaseOrderRecord } {
  const purchaseOrder = db.purchaseOrders.find((order) => order.id === purchaseOrderId);
  if (!purchaseOrder) throw new Error('Não foi possível localizar o pedido para edição.');
  if (purchaseOrder.orderStatus === 'cancelled') throw new Error('Pedidos cancelados permanecem bloqueados para edição.');
  if (!input.length) throw new Error('O pedido precisa ter ao menos um item.');
  if (input.length !== purchaseOrder.items.length) throw new Error('A edição deve manter todos os itens do pedido.');

  const lineIds = getPurchaseOrderLineIds(purchaseOrder);
  const orderItemByLine = new Map(purchaseOrder.items.map((item, index) => [lineIds[index], item]));
  const unusedLinesByProduct = new Map<string, string[]>();
  purchaseOrder.items.forEach((item, index) => {
    const lines = unusedLinesByProduct.get(item.productId) || [];
    lines.push(lineIds[index]);
    unusedLinesByProduct.set(item.productId, lines);
  });
  const usedLineIds = new Set<string>();
  const normalizedInput = input.map((item) => {
    let lineId = item.lineId && orderItemByLine.has(item.lineId) ? item.lineId : undefined;
    if (!lineId) lineId = unusedLinesByProduct.get(item.productId)?.find((candidate) => !usedLineIds.has(candidate));
    if (lineId) usedLineIds.add(lineId);
    return { ...item, lineId };
  });
  if (normalizedInput.length !== purchaseOrder.items.length || usedLineIds.size !== purchaseOrder.items.length || normalizedInput.some((item) => !item.lineId || orderItemByLine.get(item.lineId)?.productId !== item.productId)) {
    throw new Error('A edição permite somente alterar unidade e quantidade, sem incluir ou remover produtos.');
  }

  const receivedQuantities = getPurchaseOrderLineReceivedQuantities(db, purchaseOrder);
  normalizedInput.forEach((item) => {
    const original = orderItemByLine.get(item.lineId || '');
    if (!original) throw new Error('Existe um produto inválido na edição do pedido.');
    if (!Number.isFinite(item.quantityBought) || item.quantityBought <= 0) {
      throw new Error(`Informe uma quantidade maior que zero para ${original.productName}.`);
    }
    const received = receivedQuantities.get(item.lineId || '') || 0;
    if (item.quantityBought + 0.000001 < received) {
      throw new Error(`A quantidade de ${original.productName} não pode ficar abaixo do já recebido (${received} ${original.unit}).`);
    }
    if (received > 0 && item.unit !== original.unit) {
      throw new Error(`A unidade de ${original.productName} não pode ser alterada depois que já houve recebimento.`);
    }
  });

  const editedByLineId = new Map(normalizedInput.map((item) => [item.lineId as string, item]));
  const editedItems = purchaseOrder.items.map((item, index) => {
    const edited = editedByLineId.get(lineIds[index])!;
    return { ...item, unit: edited.unit, quantityBought: edited.quantityBought };
  });
  const editedOrder: PurchaseOrderRecord = {
    ...purchaseOrder,
    totalAmount: editedItems.reduce((total, item) => total + item.quantityBought * (item.pricePaid || 0), 0),
    items: editedItems,
    receiptStatus: purchaseOrder.receiptStatus === 'not_tracked' && receivedQuantities.size === 0
      ? 'not_tracked'
      : getReceiptStatusFromLineQuantities({ ...purchaseOrder, items: editedItems }, receivedQuantities)
  };
  const editedByProduct = new Map<string, typeof editedItems>();
  editedItems.forEach((item) => editedByProduct.set(item.productId, [...(editedByProduct.get(item.productId) || []), item]));
  const newDb: AppDatabase = {
    ...db,
    purchaseOrders: db.purchaseOrders.map((order) => order.id === purchaseOrderId ? editedOrder : order),
    products: db.products.map((product) => ({
      ...product,
      history: product.history.map((entry, historyIndex) => {
        if (entry.purchaseOrderId !== purchaseOrderId) return entry;
        const sameOrderProductEntries = product.history.slice(0, historyIndex + 1).filter((candidate) => candidate.purchaseOrderId === purchaseOrderId).length - 1;
        const edited = editedByProduct.get(product.id)?.[sameOrderProductEntries];
        return edited ? { ...entry, quantityBought: edited.quantityBought } : entry;
      })
    })),
    quoteHistory: db.quoteHistory.map((entry) => {
      if (!entry.id.startsWith(`${purchaseOrderId}_quote_`)) return entry;
      const lineId = entry.id.slice(`${purchaseOrderId}_quote_`.length);
      const edited = editedByLineId.get(lineId) || editedByProduct.get(entry.productId)?.[0];
      return edited ? { ...entry, quantity: edited.quantityBought, unit: edited.unit } : entry;
    })
  };
  return { db: newDb, purchaseOrder: editedOrder };
}

/** Remove uma compra registrada e desfaz apenas os históricos criados por ela. */
export function deletePurchaseOrder(
  db: AppDatabase,
  purchaseOrderId: string
): { db: AppDatabase; purchaseOrder?: PurchaseOrderRecord; blockedByReceipt?: boolean; blockedByCancellation?: boolean } {
  const purchaseOrder = db.purchaseOrders.find((order) => order.id === purchaseOrderId);
  if (!purchaseOrder) return { db };
  if (purchaseOrder.orderStatus === 'cancelled') {
    return { db, purchaseOrder, blockedByCancellation: true };
  }
  if (hasPurchaseOrderReceiptActivity(db, purchaseOrder)) {
    return { db, purchaseOrder, blockedByReceipt: true };
  }

  const receiptIds = new Set(
    (db.purchaseReceipts || [])
      .filter((receipt) => receipt.purchaseOrderId === purchaseOrderId)
      .map((receipt) => receipt.id)
  );

  const convertedRequestIds = new Set(
    db.quoteRequests
      .filter((request) => request.convertedPurchaseOrderId === purchaseOrderId)
      .map((request) => request.id)
  );
  const convertedLineIds = new Set(
    db.quoteRequests
      .filter((request) => convertedRequestIds.has(request.id))
      .flatMap((request) => request.response?.lines
        .map((line) => line.id)
        .filter((lineId) => Object.values(db.selectedQuoteLines).includes(lineId)) || [])
  );

  const newDb: AppDatabase = {
    ...db,
    products: db.products.map((product) => ({
      ...product,
      history: product.history.filter((entry) =>
        entry.purchaseOrderId !== purchaseOrderId && !entry.id.startsWith(`${purchaseOrderId}_`)
      )
    })),
    quoteHistory: db.quoteHistory.filter((quote) => !quote.id.startsWith(`${purchaseOrderId}_`)),
    quoteRequests: db.quoteRequests.map((request) =>
      request.convertedPurchaseOrderId === purchaseOrderId
        ? {
            ...request,
            status: request.response ? 'responded' as const : 'sent' as const,
            convertedPurchaseOrderId: undefined
          }
        : request
    ),
    selectedQuoteLines: Object.fromEntries(
      Object.entries(db.selectedQuoteLines).filter(([, lineId]) => !convertedLineIds.has(lineId))
    ),
    purchaseReceipts: (db.purchaseReceipts || []).filter((receipt) => receipt.purchaseOrderId !== purchaseOrderId),
    inventoryMovements: (db.inventoryMovements || []).filter((movement) =>
      movement.movementType !== 'purchase_receipt' || !receiptIds.has(movement.referenceId || '')
    ),
    purchaseOrders: db.purchaseOrders.filter((order) => order.id !== purchaseOrderId)
  };

  return { db: newDb, purchaseOrder };
}

/** Reabre a NF-e relacionada quando a ordem espelho é excluída antes do recebimento. */
export function restoreTakeatNfeAfterRegularizationDelete(
  db: AppDatabase,
  purchaseOrder: PurchaseOrderRecord
): AppDatabase {
  if (purchaseOrder.source !== 'regularization') return db;
  const takeatNfeImports = (db.takeatNfeImports || []).map((entry) =>
    entry.purchaseOrderId === purchaseOrder.id || entry.id === purchaseOrder.takeatNfeImportId
      ? {
          ...entry,
          status: 'pending_review' as const,
          resolutionType: undefined,
          purchaseOrderId: undefined,
          supplierId: undefined,
          regularizationReasonCode: undefined,
          regularizationReason: undefined,
          buyerId: undefined,
          buyerName: undefined
        }
      : entry
  );
  return { ...db, takeatNfeImports };
}

/** Cancela logicamente um pedido; o pedido e o motivo ficam no histórico, mas a compra cancelada deixa de compor preços ativos. */
export function cancelPurchaseOrder(
  db: AppDatabase,
  purchaseOrderId: string,
  input: { reason: string; cancelledBy?: string; cancelledByName?: string }
): { db: AppDatabase; purchaseOrder?: PurchaseOrderRecord; blockedByReceipt?: boolean; alreadyCancelled?: boolean } {
  const purchaseOrder = db.purchaseOrders.find((order) => order.id === purchaseOrderId);
  if (!purchaseOrder) return { db };
  const reason = input.reason.trim();
  if (!reason) throw new Error('Informe obrigatoriamente o motivo do cancelamento.');
  if (purchaseOrder.orderStatus === 'cancelled') return { db, purchaseOrder, alreadyCancelled: true };
  if (
    purchaseOrder.receiptStatus === 'partially_received' ||
    purchaseOrder.receiptStatus === 'received' ||
    (db.purchaseReceipts || []).some((receipt) => receipt.purchaseOrderId === purchaseOrderId)
  ) {
    return { db, purchaseOrder, blockedByReceipt: true };
  }

  const cancelledOrder: PurchaseOrderRecord = {
    ...purchaseOrder,
    orderStatus: 'cancelled',
    cancellationReason: reason,
    cancelledAt: new Date().toISOString(),
    cancelledBy: input.cancelledBy,
    cancelledByName: input.cancelledByName?.trim() || undefined
  };
  return {
    db: {
      ...db,
      products: db.products.map((product) => ({
        ...product,
        history: product.history.filter((entry) => entry.purchaseOrderId !== purchaseOrderId)
      })),
      purchaseOrders: db.purchaseOrders.map((order) => order.id === purchaseOrderId ? cancelledOrder : order)
    },
    purchaseOrder: cancelledOrder
  };
}

/** Inclui deliberadamente um pedido histórico real na fila de recebimento. */
export function markPurchaseOrderForReceiptTracking(
  db: AppDatabase,
  purchaseOrderId: string
): AppDatabase {
  return {
    ...db,
    purchaseOrders: db.purchaseOrders.map((order) =>
      order.id === purchaseOrderId && order.orderStatus !== 'cancelled' && order.receiptStatus !== 'received'
        ? { ...order, receiptStatus: 'pending' as const }
        : order
    )
  };
}

// Gera o catálogo base para a gerente preencher
export function generateManagerCatalog(products: Product[]): WeeklyOrderExport {
  const now = new Date();
  const dateStr = now.toISOString().split('T')[0];

  return {
    version: '1.0',
    exportedAt: now.toISOString(),
    generatedBy: 'admin',
    orderDate: dateStr,
    title: `Checklist de Compras - ${dateStr}`,
    items: deduplicateProductsById(products).filter((p) => !p.inventoryOnly).map((p) => {
      const last = getLastPurchase(p);
      return {
        productId: p.id,
        productName: p.name,
        category: p.category,
        unit: p.unit,
        selected: false,
        desiredQuantity: undefined,
        lastPurchasedQuantity: last?.quantityBought,
        notes: ''
      };
    })
  };
}

/** Compatibilidade: versões antigas inferiam a seleção pela quantidade/observação. */
export function isWeeklyOrderItemSelected(item: {
  selected?: boolean;
  desiredQuantity?: number;
  notes?: string;
}): boolean {
  if (typeof item.selected === 'boolean') return item.selected;
  return (item.desiredQuantity !== undefined && item.desiredQuantity > 0) || Boolean(item.notes?.trim());
}

/**
 * Mescla snapshots da demanda sem perder identidades adicionadas localmente.
 * Isso mantém o requisitante visível enquanto uma base Supabase antiga ainda
 * não possui as colunas requester_* e também evita apagar nomes já carregados.
 */
export function mergeWeeklyDemandSnapshots(
  primary?: AppDatabase['weeklyDemand'],
  fallback?: AppDatabase['weeklyDemand']
): AppDatabase['weeklyDemand'] | undefined {
  if (!primary) return fallback;
  if (!fallback) return primary;

  const primaryTime = Date.parse(primary.updatedAt || '') || 0;
  const fallbackTime = Date.parse(fallback.updatedAt || '') || 0;
  // O trigger updated_at do Supabase pode ficar alguns segundos à frente do
  // relógio do navegador enquanto os itens filhos ainda estão sendo gravados.
  // Nesse intervalo, um snapshot remoto vazio não pode apagar a seleção local.
  if (primary.items.length === 0 && fallback.items.length > 0 && primaryTime - fallbackTime <= 10_000) {
    return {
      ...primary,
      ...fallback,
      updatedAt: primary.updatedAt,
      items: fallback.items
    };
  }
  const newer = primaryTime >= fallbackTime ? primary : fallback;
  const older = newer === primary ? fallback : primary;
  const olderItems = new Map(older.items.map((item) => [item.productId, item]));

  return {
    ...newer,
    items: newer.items.map((item) => {
      const previous = olderItems.get(item.productId);
      if (!previous) return item;
      return {
        ...previous,
        ...item,
        // O Supabase pode entregar a demanda antes de a linha filha com o
        // preço terminar de ser gravada. Nunca deixe esse snapshot parcial
        // apagar o preço que já foi digitado localmente.
        ...(Object.prototype.hasOwnProperty.call(item, 'currentPrice')
          ? { currentPrice: item.currentPrice }
          : { currentPrice: previous.currentPrice }),
        supplierId: item.supplierId || previous.supplierId,
        requesterId: item.requesterId || previous.requesterId,
        requesterName: item.requesterName || previous.requesterName,
        buyerId: item.buyerId || previous.buyerId,
        buyerName: item.buyerName || previous.buyerName
      };
    })
  };
}

export function demandNeedsIdentityRepair(
  remote?: AppDatabase['weeklyDemand'],
  merged?: AppDatabase['weeklyDemand']
): boolean {
  if (!remote || !merged) return false;
  const remoteByProduct = new Map(remote.items.map((item) => [item.productId, item]));
  return merged.items.some((item) => {
    const remoteItem = remoteByProduct.get(item.productId);
    return Boolean(
      (item.requesterId || item.requesterName) &&
      (!remoteItem?.requesterId && !remoteItem?.requesterName)
    );
  });
}

// Formata texto linear pronto para WhatsApp, com a categoria em uma coluna própria.
export function formatManagerOrderForWhatsApp(exportData: WeeklyOrderExport): string {
  const selectedItems = exportData.items.filter(isWeeklyOrderItemSelected);

  if (selectedItems.length === 0) {
    return `*Lista de Compras da Semana (${exportData.orderDate})*\nNenhum item marcado com quantidade.`;
  }

  // Agrupa por categoria, mas mantém todos os itens em linhas consecutivas.
  const groups: Record<string, typeof selectedItems> = {};
  selectedItems.forEach((item) => {
    if (!groups[item.category]) groups[item.category] = [];
    groups[item.category].push(item);
  });

  let message = `🛒 *PEDIDO DA SEMANA - ${exportData.orderDate}*\n`;
  message += `Total de itens solicitados: ${selectedItems.length}\n\n`;
  message += `*Categoria* | *Produto* | *Quantidade* | *Última compra* | *Observação*\n`;

  for (const [category, items] of Object.entries(groups)) {
    items.forEach((it) => {
      const qtdStr = it.desiredQuantity !== undefined ? `${it.desiredQuantity} ${it.unit}` : `(Verificar)`;
      const lastQtd = it.lastPurchasedQuantity !== undefined ? `${it.lastPurchasedQuantity} ${it.unit}` : '—';
      const notes = it.notes?.trim() || '—';
      message += `• ${category} | ${it.productName} | ${qtdStr} | ${lastQtd} | ${notes}\n`;
    });
  }

  // O comprador pode colar este texto no app e o parser reconhece as linhas
  // lineares com "• Categoria | Produto | quantidade unidade | ...".
  message += `_Enviado via App Lista de Compras_`;

  return message;
}

// Parser inteligente: extrai dados de texto colado do WhatsApp ou JSON bruto
export function parsePastedOrderText(
  pastedText: string,
  existingProducts: Product[]
): {
  date: string;
  items: Array<{
    productId: string;
    productName: string;
    category: string;
    unit: any;
    desiredQuantity?: number;
    lastPurchasedQuantity?: number;
    notes?: string;
  }>;
} {
  // Arquivos baixados de celular/WhatsApp podem vir com BOM, bloco markdown
  // ```json ... ``` ou pequenos caracteres antes/depois do objeto JSON.
  const withoutBom = pastedText.replace(/^\uFEFF/, '').trim();
  const fencedMatch = withoutBom.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const trimmed = (fencedMatch ? fencedMatch[1] : withoutBom).trim();
  const today = new Date().toISOString().split('T')[0];

  // 1. Tenta extrair pelo bloco compacto delimitado: ---DADOS-PEDIDO-START--- ... ---DADOS-PEDIDO-END---
  const startTag = '---DADOS-PEDIDO-START---';
  const endTag = '---DADOS-PEDIDO-END---';
  if (trimmed.includes(startTag) && trimmed.includes(endTag)) {
    try {
      const part = trimmed.split(startTag)[1].split(endTag)[0].trim();
      const parsed = JSON.parse(part);
      if (parsed && Array.isArray(parsed.it)) {
        return {
          date: parsed.d || today,
          items: parsed.it.map((it: any) => ({
            productId: it.id,
            productName: it.n,
            category: it.c,
            unit: it.u,
            desiredQuantity: it.q,
            lastPurchasedQuantity: it.lq,
            notes: it.o
          }))
        };
      }
    } catch (e) {
      console.warn('Falha ao processar bloco compacto, tentando outros parsers', e);
    }
  }

  // 2. Tenta parsear como JSON direto (export completo ou payload)
  try {
    const directJson = JSON.parse(trimmed);
    if (directJson && Array.isArray(directJson.items)) {
      return {
        date: directJson.orderDate || today,
        items: directJson.items
      };
    }
    if (directJson && Array.isArray(directJson.it)) {
      return {
        date: directJson.d || today,
        items: directJson.it.map((it: any) => ({
          productId: it.id,
          productName: it.n,
          category: it.c,
          unit: it.u,
          desiredQuantity: it.q,
          lastPurchasedQuantity: it.lq,
          notes: it.o
        }))
      };
    }
  } catch (e) {
    // Não é JSON puro, continua para o parser de texto linha por linha
  }

  // 3. Parser de texto formatado do WhatsApp (linhas com "• Produto: 10 UN...")
  const lines = trimmed.split('\n');
  const items: Array<{
    productId: string;
    productName: string;
    category: string;
    unit: any;
    desiredQuantity?: number;
    lastPurchasedQuantity?: number;
    notes?: string;
  }> = [];

  let extractedDate = today;
  const dateMatch = trimmed.match(/(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})/);
  if (dateMatch) {
    extractedDate = dateMatch[1].replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1');
  }

  let currentCategory = 'Geral';

  for (const line of lines) {
    const l = line.trim();
    if (!l) continue;

    // Detecta cabeçalhos de categoria como "📂 HORTIFRÚTI"
    if (l.startsWith('📂') || l.startsWith('*📂') || l.startsWith('Setor:')) {
      const cleanCat = l.replace(/[📂*]/g, '').trim();
      if (cleanCat) currentCategory = cleanCat;
      continue;
    }

    // Detecta linhas de produto com marcador "•" ou "-"
    if (l.startsWith('•') || l.startsWith('-') || l.startsWith('*•')) {
      const cleanLine = l.replace(/^[•\-\*]+\s*/, '').replace(/\*+/g, '');

      // Formato linear novo: "Categoria | Produto | 25 KG | 20 KG | observação".
      // A categoria vem em todas as linhas para que a mensagem permaneça tabular
      // no WhatsApp, sem criar blocos separados por cabeçalho.
      const linearParts = cleanLine.split('|').map((part) => part.trim());
      if (linearParts.length >= 3) {
        const [rawCategory, rawName, quantityCell, lastCell = '—', ...noteParts] = linearParts;
        if (rawCategory && rawName && quantityCell) {
          const qtdMatch = quantityCell.match(/^([\d.,]+)\s*([A-Za-zÇç]+)?/);
          let desiredQuantity: number | undefined;
          let unit = 'UN';

          if (qtdMatch) {
            const val = parseFloat(qtdMatch[1].replace(',', '.'));
            if (!isNaN(val)) desiredQuantity = val;
            if (qtdMatch[2]) unit = qtdMatch[2].toUpperCase();
          }

          const lastQtdMatch = lastCell.match(/^([\d.,]+)\s*([A-Za-zÇç]+)?/);
          const parsedLastQuantity = lastQtdMatch
            ? parseFloat(lastQtdMatch[1].replace(',', '.'))
            : undefined;
          const notes = noteParts.join(' | ').replace(/^—$/, '').trim();
          const matchedProduct = existingProducts.find(
            (p) => p.name.toLowerCase().trim() === rawName.toLowerCase().trim()
          ) || existingProducts.find(
            (p) => p.name.toLowerCase().includes(rawName.toLowerCase()) || rawName.toLowerCase().includes(p.name.toLowerCase())
          );

          items.push({
            productId: matchedProduct?.id || `prod_text_${Date.now()}_${items.length}`,
            productName: matchedProduct?.name || rawName,
            category: matchedProduct?.category || rawCategory,
            unit: (matchedProduct?.unit || unit) as any,
            desiredQuantity,
            lastPurchasedQuantity: parsedLastQuantity ?? (matchedProduct ? getLastPurchase(matchedProduct)?.quantityBought : undefined),
            notes
          });
          continue;
        }
      }

      // Exemplo de formato: "Tomate Italiano: 25 KG [Última: 20 KG] - Obs: bem maduro"
      const colonIdx = cleanLine.indexOf(':');
      if (colonIdx > 0) {
        const rawName = cleanLine.substring(0, colonIdx).trim();
        const rest = cleanLine.substring(colonIdx + 1).trim();

        // Extrai quantidade e unidade (ex: "25 KG")
        const qtdMatch = rest.match(/^([\d.,]+)\s*([A-Za-zÇç]+)?/);
        let desiredQuantity: number | undefined;
        let unit = 'UN';

        if (qtdMatch) {
          const numStr = qtdMatch[1].replace(',', '.');
          const val = parseFloat(numStr);
          if (!isNaN(val)) desiredQuantity = val;
          if (qtdMatch[2]) unit = qtdMatch[2].toUpperCase();
        }

        // Extrai observação
        let notes = '';
        if (rest.includes('Obs:') || rest.includes('obs:')) {
          const obsParts = rest.split(/Obs:|obs:/);
          if (obsParts.length > 1) {
            notes = obsParts[1].replace(/^[ \-_]+/, '').replace(/[\*\_]+/g, '').trim();
          }
        }

        // Tenta associar a um produto existente pelo nome
        const matchedProduct = existingProducts.find(
          (p) => p.name.toLowerCase().trim() === rawName.toLowerCase().trim()
        ) || existingProducts.find(
          (p) => p.name.toLowerCase().includes(rawName.toLowerCase()) || rawName.toLowerCase().includes(p.name.toLowerCase())
        );

        items.push({
          productId: matchedProduct?.id || `prod_text_${Date.now()}_${items.length}`,
          productName: matchedProduct?.name || rawName,
          category: matchedProduct?.category || currentCategory,
          unit: (matchedProduct?.unit || unit) as any,
          desiredQuantity,
          lastPurchasedQuantity: matchedProduct ? getLastPurchase(matchedProduct)?.quantityBought : undefined,
          notes
        });
      }
    }
  }

  return {
    date: extractedDate,
    items
  };
}

// Remove marcadores de formatação que podem ser reinterpretados pelo WhatsApp
// ou por clientes que renderizam Markdown ao copiar a mensagem.
function cleanWhatsAppValue(value: string): string {
  return value
    .replace(/[\*_~`]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Monta o link do WhatsApp codificando os parâmetros como texto de formulário. */
export function buildWhatsAppSendUrl(phone: string | undefined, message: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  const normalizedPhone = digits && !digits.startsWith('55') ? `55${digits}` : digits;
  const params = new URLSearchParams();
  if (normalizedPhone) params.set('phone', normalizedPhone);
  params.set('text', message);
  return `https://api.whatsapp.com/send?${params.toString()}`;
}

// Disparo de cotação por fornecedor para WhatsApp
export function formatSupplierOrderForWhatsApp(
  supplier: Supplier,
  items: Array<{
    productName: string;
    unit: string;
    quantity: number;
    price?: number;
    notes?: string;
  }>,
  orderDate: string
): string {
  const contactName = supplier.contactName ? cleanWhatsAppValue(supplier.contactName) : '';
  let msg = contactName
    ? `Olá ${contactName}, tudo bem?\n`
    : 'Olá, tudo bem?\n';
  msg += 'Favor enviar sua melhor proposta para os itens a seguir:\n\n';

  items.forEach((item) => {
    const productName = cleanWhatsAppValue(item.productName);
    const notes = item.notes ? cleanWhatsAppValue(item.notes) : '';
    msg += `- ${productName}: ${item.quantity} ${item.unit}`;
    if (notes) {
      msg += ` - ${notes}`;
    }
    msg += '\n';
  });

  msg += '\nFavor informar também a previsão de entrega e a condição de pagamento. Obrigado!';
  return msg;
}

/** Formata a confirmação do pedido final negociado para o WhatsApp do fornecedor. */
export function formatPurchaseConfirmationForWhatsApp(
  supplier: Supplier,
  purchaseOrder: PurchaseOrderRecord
): string {
  const contactName = supplier.contactName ? cleanWhatsAppValue(supplier.contactName) : '';
  const orderDate = purchaseOrder.orderDate.split('-').reverse().join('/');
  const purchaseLabel = purchaseOrder.source === 'manual'
    ? 'compra manual'
    : purchaseOrder.source === 'operational'
      ? 'compra da lista dinâmica'
      : 'pedido da semana';
  const currency = (value: number) => value.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  let msg = contactName
    ? `Olá ${contactName}, tudo bem?\n\n`
    : 'Olá, tudo bem?\n\n';
  msg += 'CONFIRMAÇÃO DE PEDIDO DE COMPRAS\n\n';
  msg += `Conforme negociação, confirmamos o ${purchaseLabel} de ${orderDate}:\n\n`;

  purchaseOrder.items.forEach((item) => {
    const productName = cleanWhatsAppValue(item.productName);
    const quantity = item.quantityBought.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
    if (item.pricePaid !== undefined) {
      const lineTotal = item.quantityBought * item.pricePaid;
      msg += `- ${productName}: ${quantity} ${item.unit} × R$ ${currency(item.pricePaid)} / ${item.unit} = R$ ${currency(lineTotal)}\n`;
    } else {
      msg += `- ${productName}: ${quantity} ${item.unit} — valor não informado\n`;
    }
  });

  msg += `\nTotal do pedido: R$ ${currency(purchaseOrder.totalAmount)}\n`;
  if (purchaseOrder.items.some((item) => item.pricePaid === undefined)) {
    msg += 'Há item(ns) sem valor informado; favor confirmar esses valores.\n';
  }
  msg += '\nFavor confirmar o recebimento, a previsão de entrega e a condição de pagamento. Obrigado!';
  return msg;
}

export function getSupplierIdsForProduct(db: AppDatabase, productId: string): string[] {
  const product = db.products.find((item) => item.id === productId);
  const linked = db.supplierProductLinks
    .filter((link) => link.productId === productId)
    .map((link) => link.supplierId);
  return Array.from(new Set([
    ...linked,
    ...(product?.supplierIds || []),
    ...(product?.defaultSupplierId ? [product.defaultSupplierId] : [])
  ]));
}

export function createSuggestionExport(
  suggestions: PendingProductSuggestion[],
  suppliers: Supplier[]
): ProductSuggestionExport {
  const supplierMap = new Map(suppliers.map((supplier) => [supplier.id, supplier.name]));
  return {
    version: '1.0',
    type: 'product-suggestions',
    exportedAt: new Date().toISOString(),
    items: suggestions.map((suggestion) => ({
      ...suggestion,
      supplierNames: suggestion.supplierIds.map((id) => supplierMap.get(id)).filter(Boolean) as string[]
    }))
  };
}

/** Retorna a data atual no formato brasileiro DD/MM/AAAA. */
export function formatTodayBrazilianDate(date: Date = new Date()): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

/** Ordena itens de pendência alfabeticamente por categoria (agrupando-os) e depois por produto. */
export function sortPendingWeeklyItems(items: WeeklyOrderSelectionItem[]): WeeklyOrderSelectionItem[] {
  return [...items].sort((left, right) => {
    const catLeft = (left.category || 'Geral').trim();
    const catRight = (right.category || 'Geral').trim();
    const catOrder = catLeft.localeCompare(catRight, 'pt-BR', { sensitivity: 'base' });
    if (catOrder !== 0) return catOrder;
    return (left.productName || '').trim().localeCompare((right.productName || '').trim(), 'pt-BR', { sensitivity: 'base' });
  });
}

/** Constrói o texto formatado para copiar ou baixar pendências de compras. */
export function buildPendingWeeklyListText(
  items: WeeklyOrderSelectionItem[],
  dateFormatted: string = formatTodayBrazilianDate()
): string {
  const sorted = sortPendingWeeklyItems(items);
  const lines = sorted
    .filter((item) => item.desiredQuantity !== undefined && item.desiredQuantity > 0)
    .map((item) => {
      const requestedDate = item.requestedAt
        ? new Date(item.requestedAt).toLocaleDateString('pt-BR')
        : 'não informada';
      return `• ${item.productName} | ${item.category} | ${item.desiredQuantity} ${item.unit} | ${requestedDate}`;
    });
  return [
    `🛒 *PENDÊNCIAS DE COMPRA - ${dateFormatted}*`,
    'Produto | Categoria | Quantidade | Solicitado em',
    ...lines,
    '',
    '_Itens ainda não fechados por fornecedor via Gestor de Compras Kantine_'
  ].join('\n');
}

/** Escapa caracteres especiais para inserção segura em HTML de impressão. */
export function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
