import { describe, expect, it } from 'vitest';
import type { AppDatabase, Product, Supplier, WeeklyOrderSelectionItem } from '../types';
import { normalizeDatabase, recordFinalPurchase } from './storage';

describe('cloudDatabase mapping & normalization', () => {
  it('garante que a estrutura local permanece íntegra após normalização', () => {
    const raw: Partial<AppDatabase> = {
      products: [
        {
          id: 'prod_test_1',
          name: 'Produto Teste',
          category: 'Limpeza',
          unit: 'UN',
          supplierIds: ['sup_test_1'],
          history: []
        }
      ],
      suppliers: [
        {
          id: 'sup_test_1',
          name: 'Fornecedor Teste',
          contactName: 'Carlos',
          email: 'carlos@teste.com',
          phone: '11999999999'
        }
      ]
    };

    const normalized = normalizeDatabase(raw);
    expect(normalized.products).toHaveLength(1);
    expect(normalized.suppliers).toHaveLength(1);
    expect(normalized.supplierProductLinks).toHaveLength(1);
    expect(normalized.supplierProductLinks[0]).toMatchObject({
      productId: 'prod_test_1',
      supplierId: 'sup_test_1'
    });
  });

  it('preserva histórico e vínculos ao registrar compra final', () => {
    const supplier: Supplier = { id: 'sup_test_1', name: 'Fornecedor Teste' };
    const product: Product = {
      id: 'prod_test_1',
      name: 'Produto Teste',
      category: 'Limpeza',
      unit: 'UN',
      supplierIds: ['sup_test_1'],
      history: []
    };
    const db = normalizeDatabase({
      suppliers: [supplier],
      products: [product],
      categories: ['Limpeza']
    });

    const item: WeeklyOrderSelectionItem = {
      productId: 'prod_test_1',
      productName: 'Produto Teste',
      category: 'Limpeza',
      unit: 'UN',
      selected: true,
      desiredQuantity: 10,
      currentPrice: 12.5,
      supplierId: 'sup_test_1'
    };

    const { db: updatedDb, purchaseOrder } = recordFinalPurchase(db, {
      date: '2026-09-30',
      supplierId: 'sup_test_1',
      items: [item]
    });

    expect(purchaseOrder.totalAmount).toBe(125);
    expect(updatedDb.purchaseOrders).toHaveLength(1);
    expect(updatedDb.products[0].history).toHaveLength(1);
    expect(updatedDb.products[0].history[0]).toMatchObject({
      quantityBought: 10,
      pricePaid: 12.5,
      supplierId: 'sup_test_1'
    });
  });
});
