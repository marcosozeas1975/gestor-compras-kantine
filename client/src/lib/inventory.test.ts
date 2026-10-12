import { describe, expect, it } from 'vitest';
import type { Product, Supplier, WeeklyOrderSelectionItem } from '../types';
import {
  confirmPurchaseReceipt,
  calculateUnitPriceFromLineTotal,
  cancelPurchaseOrder,
  getInventoryBalanceMap,
  getUnitConversionFactor,
  getPurchaseOrderLineReceivedQuantities,
  getPurchaseOrderReceivedQuantities,
  generateManagerCatalog,
  normalizeDatabase,
  recordInventoryCount,
  recordManualInventoryIssue,
  recordFinalPurchase,
  deletePurchaseOrder,
  markPurchaseOrderForReceiptTracking,
  updatePurchaseOrderItems
} from './storage';

describe('controle de estoque', () => {
  const product: Product = {
    id: 'prod_inventory_test',
    name: 'Produto de estoque',
    category: 'Geral',
    unit: 'KG',
    supplierIds: ['sup_inventory_test'],
    history: []
  };
  const supplier: Supplier = { id: 'sup_inventory_test', name: 'Fornecedor de estoque' };

  function buildDatabase() {
    return normalizeDatabase({ products: [product], suppliers: [supplier], categories: ['Geral'] });
  }

  function buildOrder(db: ReturnType<typeof buildDatabase>) {
    const item: WeeklyOrderSelectionItem = {
      productId: product.id,
      productName: product.name,
      category: product.category,
      unit: product.unit,
      selected: true,
      requestedQuantity: 10,
      desiredQuantity: 10,
      currentPrice: 18.5,
      supplierId: supplier.id,
      requesterName: 'Produção',
      buyerName: 'Compras'
    };
    return recordFinalPurchase(db, {
      date: '2026-10-05',
      source: 'operational',
      supplierId: supplier.id,
      items: [item]
    });
  }

  it('abastece somente a quantidade efetivamente recebida', () => {
    const db = buildDatabase();
    const { db: purchaseDb, purchaseOrder } = buildOrder(db);
    const result = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      confirmedByName: 'Conferente',
      items: [{
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        quantityOrdered: 10,
        quantityReceived: 8,
        orderedUnitPrice: 18.5,
        receivedUnitPrice: 19
      }]
    });

    expect(result.receipt.items[0].quantityReceived).toBe(8);
    expect(result.db.inventoryMovements).toHaveLength(1);
    expect(getInventoryBalanceMap(result.db).get(product.id)).toBe(8);
  });

  it('registra baixa manual como saída negativa', () => {
    const result = recordManualInventoryIssue(buildDatabase(), {
      productId: product.id,
      quantity: 2.5,
      movementDate: '2026-10-07',
      destination: 'Produção de croissant',
      reason: 'Consumo da produção',
      createdByName: 'Operação'
    });

    expect(result.movement.quantityDelta).toBe(-2.5);
    expect(result.movement).toMatchObject({ destination: 'Produção de croissant', reason: 'Consumo da produção' });
    expect(getInventoryBalanceMap(result.db).get(product.id)).toBe(-2.5);
  });

  it('exige destino e justificativa na baixa manual', () => {
    expect(() => recordManualInventoryIssue(buildDatabase(), {
      productId: product.id,
      quantity: 1,
      movementDate: '2026-10-07',
      destination: '   ',
      reason: 'Consumo'
    })).toThrow('destino');
    expect(() => recordManualInventoryIssue(buildDatabase(), {
      productId: product.id,
      quantity: 1,
      movementDate: '2026-10-07',
      destination: 'Produção',
      reason: '   '
    })).toThrow('motivo');
  });

  it('normaliza itens de estoque como produto ou subproduto', () => {
    const normalized = normalizeDatabase({
      products: [{ ...product, id: 'parent_product', itemType: undefined }, {
        ...product,
        id: 'sub_product',
        name: 'Subproduto de teste',
        itemType: 'subproduct',
        parentProductId: 'parent_product'
      }]
    });
    expect(normalized.products[0].itemType).toBe('product');
    expect(normalized.products[1]).toMatchObject({ itemType: 'subproduct', parentProductId: 'parent_product' });
  });

  it('deduplica produtos pelo ID sem descartar fornecedores nem histórico', () => {
    const duplicate = {
      ...product,
      name: 'Nome alternativo do mesmo registro',
      supplierIds: ['sup_outro_fornecedor'],
      history: [{ id: 'hist_duplicate', date: '2026-10-01', weekLabel: 'Semana 40', quantityBought: 2, pricePaid: 5 }]
    };
    const normalized = normalizeDatabase({ products: [product, duplicate] });

    expect(normalized.products).toHaveLength(1);
    expect(normalized.products[0].id).toBe(product.id);
    expect(normalized.products[0].supplierIds).toEqual([product.supplierIds[0], 'sup_outro_fornecedor']);
    expect(normalized.products[0].history.map((entry) => entry.id)).toContain('hist_duplicate');
    expect(generateManagerCatalog([product, duplicate]).items.map((item) => item.productId)).toEqual([product.id]);
  });

  it('não inclui itens exclusivos do estoque na demanda de compras', () => {
    const normalized = normalizeDatabase({ products: [{ ...product, inventoryOnly: true }, { ...product, id: 'purchase_product', name: 'Produto comprável' }] });
    expect(generateManagerCatalog(normalized.products).items.map((item) => item.productId)).toEqual(['purchase_product']);
  });

  it('registra inventário e cria ajuste pela diferença encontrada', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    const { db: receivedDb } = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 10 }]
    });
    const result = recordInventoryCount(receivedDb, {
      productId: product.id,
      countedQuantity: 7,
      countedDate: '2026-10-10',
      countedByName: 'Auditoria',
      notes: 'Saldo incorreto atualizado após conferência física'
    });

    expect(result.count).toMatchObject({ countedByName: 'Auditoria', notes: 'Saldo incorreto atualizado após conferência física' });
    expect(result.count.items[0]).toMatchObject({ systemQuantity: 10, countedQuantity: 7, adjustmentQuantity: -3, notes: 'Saldo incorreto atualizado após conferência física' });
    expect(result.movement?.movementType).toBe('inventory_adjustment');
    expect(getInventoryBalanceMap(result.db).get(product.id)).toBe(7);
  });

  it('não permite confirmar o mesmo pedido duas vezes', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    const first = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 10 }]
    });

    expect(() => confirmPurchaseReceipt(first.db, {
      purchaseOrder,
      receivedDate: '2026-10-07',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 10 }]
    })).toThrow('Restante disponível: 0');
  });

  it('permite receber um pedido em etapas e só conclui quando todos os itens chegam', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    const first = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 4 }]
    });

    expect(first.db.purchaseOrders[0].receiptStatus).toBe('partially_received');
    expect(getPurchaseOrderReceivedQuantities(first.db, purchaseOrder.id).get(product.id)).toBe(4);
    expect(getInventoryBalanceMap(first.db).get(product.id)).toBe(4);

    const second = confirmPurchaseReceipt(first.db, {
      purchaseOrder,
      receivedDate: '2026-10-07',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 6 }]
    });

    expect(second.db.purchaseReceipts).toHaveLength(2);
    expect(second.db.purchaseOrders[0].receiptStatus).toBe('received');
    expect(getPurchaseOrderReceivedQuantities(second.db, purchaseOrder.id).get(product.id)).toBe(10);
    expect(getInventoryBalanceMap(second.db).get(product.id)).toBe(10);
  });

  it('registra produto substituto e converte quantidades separadamente para pedido e unidade-base do estoque', () => {
    const db = buildDatabase();
    const substitute: Product = {
      id: 'prod_substitute_test',
      name: 'Produto substituto em unidade',
      category: 'Geral',
      unit: 'UN',
      supplierIds: [supplier.id],
      history: []
    };
    const { db: purchaseDb, purchaseOrder } = buildOrder(normalizeDatabase({
      products: [product, substitute],
      suppliers: [supplier],
      categories: ['Geral']
    }));
    const first = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{
        purchaseOrderItemId: purchaseOrder.items[0].lineId,
        orderProductId: product.id,
        orderQuantityReceived: 8,
        orderConversionFactor: 4,
        stockQuantityReceived: 24,
        stockUnit: 'UN',
        stockConversionFactor: 12,
        receivedStockUnitPrice: 10,
        receivedLineTotal: 240,
        productId: substitute.id,
        productName: substitute.name,
        unit: 'CX',
        quantityOrdered: 10,
        quantityReceived: 2,
        receivedUnitPrice: 120
      }]
    });

    expect(first.db.purchaseOrders[0].receiptStatus).toBe('partially_received');
    expect(getPurchaseOrderReceivedQuantities(first.db, purchaseOrder.id).get(product.id)).toBe(8);
    expect(first.receipt.items[0]).toMatchObject({
      orderProductId: product.id,
      orderQuantityReceived: 8,
      productId: substitute.id,
      unit: 'CX',
      quantityReceived: 2,
      stockQuantityReceived: 24,
      stockUnit: 'UN'
    });
    expect(getInventoryBalanceMap(first.db).get(substitute.id)).toBe(24);
    expect(getInventoryBalanceMap(first.db).get(product.id)).toBeUndefined();

    const final = confirmPurchaseReceipt(first.db, {
      purchaseOrder,
      receivedDate: '2026-10-07',
      items: [{
        purchaseOrderItemId: purchaseOrder.items[0].lineId,
        orderProductId: product.id,
        orderQuantityReceived: 2,
        orderConversionFactor: 1,
        stockQuantityReceived: 2,
        stockUnit: 'KG',
        stockConversionFactor: 1,
        productId: product.id,
        productName: product.name,
        unit: 'KG',
        quantityOrdered: 10,
        quantityReceived: 2
      }]
    });
    expect(final.db.purchaseOrders[0].receiptStatus).toBe('received');
    expect(getInventoryBalanceMap(final.db).get(substitute.id)).toBe(24);
    expect(getInventoryBalanceMap(final.db).get(product.id)).toBe(2);
  });

  it('converte automaticamente somente entre unidades conhecidas e equivalentes', () => {
    expect(getUnitConversionFactor('ML', 'L')).toBe(0.001);
    expect(getUnitConversionFactor('LT', 'L')).toBe(1);
    expect(getUnitConversionFactor('KG', 'UN')).toBeUndefined();
  });

  it('recalcula o preço unitário da conferência pelo total fiscal e pela quantidade alterada', () => {
    expect(calculateUnitPriceFromLineTotal(240, 8)).toBe(30);
    expect(calculateUnitPriceFromLineTotal(240, 2)).toBe(120);
    expect(calculateUnitPriceFromLineTotal(240, 0)).toBeUndefined();
  });

  it('permite excluir pedido com recibo zerado, mas bloqueia quando houve entrada real', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    const receiptWithoutReceivedItems = {
      id: 'receipt_empty',
      purchaseOrderId: purchaseOrder.id,
      receivedDate: '2026-10-06',
      receivedAt: '2026-10-06T12:00:00.000Z',
      items: [{
        purchaseOrderItemId: purchaseOrder.items[0].lineId,
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        quantityOrdered: 10,
        quantityReceived: 0
      }]
    };
    const withEmptyReceipt = normalizeDatabase({
      ...purchaseDb,
      purchaseReceipts: [receiptWithoutReceivedItems]
    });
    const deleted = deletePurchaseOrder(withEmptyReceipt, purchaseOrder.id);
    expect(deleted.blockedByReceipt).toBeUndefined();
    expect(deleted.db.purchaseOrders).toHaveLength(0);
    expect(deleted.db.purchaseReceipts).toHaveLength(0);

    const actualReceipt = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{
        purchaseOrderItemId: purchaseOrder.items[0].lineId,
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        quantityOrdered: 10,
        quantityReceived: 1
      }]
    });
    const blocked = deletePurchaseOrder(actualReceipt.db, purchaseOrder.id);
    expect(blocked.blockedByReceipt).toBe(true);
    expect(blocked.db.purchaseOrders).toHaveLength(1);
  });

  it('recebe separadamente linhas do mesmo produto com preços e quantidades diferentes', () => {
    const order = {
      id: 'purchase_duplicate_product_lines',
      orderDate: '2026-10-10',
      recordedAt: '2026-10-10T10:00:00.000Z',
      weekLabel: 'Lista dinâmica de 10/10',
      supplierId: supplier.id,
      source: 'operational' as const,
      orderStatus: 'active' as const,
      receiptStatus: 'pending' as const,
      totalAmount: 330,
      items: [
        { lineId: 'purchase_duplicate_product_lines_prod_inventory_test_line_1', productId: product.id, productName: product.name, unit: 'KG' as const, quantityBought: 8, pricePaid: 35, supplierId: supplier.id },
        { lineId: 'purchase_duplicate_product_lines_prod_inventory_test_line_2', productId: product.id, productName: product.name, unit: 'KG' as const, quantityBought: 1, pricePaid: 50, supplierId: supplier.id }
      ]
    };
    const db = normalizeDatabase({ products: [product], suppliers: [supplier], purchaseOrders: [order] });
    const normalizedOrder = db.purchaseOrders[0];
    const firstLineId = normalizedOrder.items[0].lineId!;
    const secondLineId = normalizedOrder.items[1].lineId!;

    const firstReceipt = confirmPurchaseReceipt(db, {
      purchaseOrder: normalizedOrder,
      receivedDate: '2026-10-12',
      items: [
        { purchaseOrderItemId: firstLineId, productId: product.id, productName: product.name, unit: 'KG', quantityOrdered: 8, quantityReceived: 3, orderedUnitPrice: 35, receivedUnitPrice: 35 },
        { purchaseOrderItemId: secondLineId, productId: product.id, productName: product.name, unit: 'KG', quantityOrdered: 1, quantityReceived: 1, orderedUnitPrice: 50, receivedUnitPrice: 50 }
      ]
    });

    expect(firstReceipt.receipt.items.map((item) => [item.purchaseOrderItemId, item.quantityReceived, item.receivedUnitPrice])).toEqual([
      [firstLineId, 3, 35],
      [secondLineId, 1, 50]
    ]);
    expect(getPurchaseOrderLineReceivedQuantities(firstReceipt.db, normalizedOrder)).toEqual(new Map([[firstLineId, 3], [secondLineId, 1]]));
    expect(getPurchaseOrderReceivedQuantities(firstReceipt.db, normalizedOrder.id).get(product.id)).toBe(4);
    expect(getInventoryBalanceMap(firstReceipt.db).get(product.id)).toBe(4);
    expect(firstReceipt.db.purchaseOrders[0].receiptStatus).toBe('partially_received');

    const secondReceipt = confirmPurchaseReceipt(firstReceipt.db, {
      purchaseOrder: normalizedOrder,
      receivedDate: '2026-10-13',
      items: [
        { purchaseOrderItemId: firstLineId, productId: product.id, productName: product.name, unit: 'KG', quantityOrdered: 8, quantityReceived: 5 },
        { purchaseOrderItemId: secondLineId, productId: product.id, productName: product.name, unit: 'KG', quantityOrdered: 1, quantityReceived: 0 }
      ]
    });
    expect(getPurchaseOrderLineReceivedQuantities(secondReceipt.db, normalizedOrder)).toEqual(new Map([[firstLineId, 8], [secondLineId, 1]]));
    expect(secondReceipt.db.purchaseOrders[0].receiptStatus).toBe('received');
    expect(getInventoryBalanceMap(secondReceipt.db).get(product.id)).toBe(9);
  });

  it('cancela logicamente o pedido, exige motivo e remove seus preços dos ativos', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    expect(() => cancelPurchaseOrder(purchaseDb, purchaseOrder.id, { reason: '   ' })).toThrow('motivo do cancelamento');

    const result = cancelPurchaseOrder(purchaseDb, purchaseOrder.id, {
      reason: 'Fornecedor não confirmou o prazo',
      cancelledBy: 'user-cancelled',
      cancelledByName: 'Compras'
    });

    expect(result.purchaseOrder).toMatchObject({
      orderStatus: 'cancelled',
      cancellationReason: 'Fornecedor não confirmou o prazo',
      cancelledBy: 'user-cancelled',
      cancelledByName: 'Compras'
    });
    expect(result.db.purchaseOrders).toHaveLength(1);
    expect(result.db.products[0].history).toHaveLength(0);
  });

  it('não permite cancelar pedido que já teve recebimento', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    const received = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 4 }]
    });
    const result = cancelPurchaseOrder(received.db, purchaseOrder.id, { reason: 'Pedido duplicado' });
    expect(result.blockedByReceipt).toBe(true);
    expect(result.db.purchaseOrders[0].orderStatus).toBe('active');
  });

  it('marca pedidos novos como pendentes e recebimentos confirmados como recebidos', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    expect(purchaseOrder.receiptStatus).toBe('pending');

    const result = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 10 }]
    });

    expect(result.db.purchaseOrders[0].receiptStatus).toBe('received');
  });

  it('permite editar unidade e quantidade de um pedido já fechado e recalcula os históricos', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    const result = updatePurchaseOrderItems(purchaseDb, purchaseOrder.id, [{
      productId: product.id,
      unit: 'PCT',
      quantityBought: 12
    }]);

    expect(result.purchaseOrder).toMatchObject({ totalAmount: 222 });
    expect(result.purchaseOrder?.items[0]).toMatchObject({ unit: 'PCT', quantityBought: 12 });
    expect(result.db.products[0].history[0]).toMatchObject({ quantityBought: 12 });
    expect(result.db.quoteHistory[0]).toMatchObject({ quantity: 12, unit: 'PCT' });
  });

  it('não permite reduzir abaixo do recebido nem trocar unidade após recebimento', () => {
    const { db: purchaseDb, purchaseOrder } = buildOrder(buildDatabase());
    const received = confirmPurchaseReceipt(purchaseDb, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 4 }]
    });

    expect(() => updatePurchaseOrderItems(received.db, purchaseOrder.id, [{
      productId: product.id,
      unit: 'KG',
      quantityBought: 3
    }])).toThrow('abaixo do já recebido');
    expect(() => updatePurchaseOrderItems(received.db, purchaseOrder.id, [{
      productId: product.id,
      unit: 'PCT',
      quantityBought: 10
    }])).toThrow('não pode ser alterada');
  });

  it('não promove pedido legado sem marcador para a fila de recebimento', () => {
    const { purchaseOrder } = buildOrder(buildDatabase());
    const legacy = normalizeDatabase({
      products: [product],
      suppliers: [supplier],
      purchaseOrders: [{ ...purchaseOrder, receiptStatus: undefined }]
    });

    expect(legacy.purchaseOrders[0].receiptStatus).toBe('not_tracked');
  });

  it('permite incluir explicitamente um pedido histórico ainda não recebido', () => {
    const { purchaseOrder } = buildOrder(buildDatabase());
    const legacy = normalizeDatabase({
      products: [product],
      suppliers: [supplier],
      purchaseOrders: [{ ...purchaseOrder, receiptStatus: undefined }]
    });
    const tracked = markPurchaseOrderForReceiptTracking(legacy, purchaseOrder.id);

    expect(tracked.purchaseOrders[0].receiptStatus).toBe('pending');
  });

  it('descarta recebimentos e entradas que não apontam para um pedido real', () => {
    const { purchaseOrder } = buildOrder(buildDatabase());
    const normalized = normalizeDatabase({
      products: [product],
      suppliers: [supplier],
      purchaseOrders: [purchaseOrder],
      purchaseReceipts: [
        {
          id: 'receipt_valid',
          purchaseOrderId: purchaseOrder.id,
          receivedDate: '2026-10-06',
          receivedAt: '2026-10-06T12:00:00.000Z',
          items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 8 }]
        },
        {
          id: 'receipt_orphan',
          purchaseOrderId: 'quote_request_fake',
          receivedDate: '2026-10-06',
          receivedAt: '2026-10-06T12:01:00.000Z',
          items: [{ productId: product.id, productName: product.name, unit: product.unit, quantityOrdered: 10, quantityReceived: 10 }]
        }
      ],
      inventoryMovements: [
        {
          id: 'movement_valid',
          productId: product.id,
          productName: product.name,
          unit: product.unit,
          movementType: 'purchase_receipt',
          quantityDelta: 8,
          movementDate: '2026-10-06',
          referenceId: 'receipt_valid'
        },
        {
          id: 'movement_quote',
          productId: product.id,
          productName: product.name,
          unit: product.unit,
          movementType: 'purchase_receipt',
          quantityDelta: 10,
          movementDate: '2026-10-06',
          referenceId: 'quote_request_fake'
        }
      ]
    });

    expect(normalized.purchaseReceipts.map((receipt) => receipt.id)).toEqual(['receipt_valid']);
    expect(normalized.inventoryMovements.map((movement) => movement.id)).toEqual(['movement_valid']);
  });
});
