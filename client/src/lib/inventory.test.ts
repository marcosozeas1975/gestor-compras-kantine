import { describe, expect, it } from 'vitest';
import type { Product, Supplier, WeeklyOrderSelectionItem } from '../types';
import {
  confirmPurchaseReceipt,
  getInventoryBalanceMap,
  normalizeDatabase,
  recordInventoryCount,
  recordManualInventoryIssue,
  recordFinalPurchase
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
      reason: 'Consumo da produção',
      createdByName: 'Operação'
    });

    expect(result.movement.quantityDelta).toBe(-2.5);
    expect(getInventoryBalanceMap(result.db).get(product.id)).toBe(-2.5);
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
      countedByName: 'Auditoria'
    });

    expect(result.count.items[0]).toMatchObject({ systemQuantity: 10, countedQuantity: 7, adjustmentQuantity: -3 });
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
    })).toThrow('já possui recebimento');
  });
});
