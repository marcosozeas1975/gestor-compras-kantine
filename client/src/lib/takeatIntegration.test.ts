import { describe, it, expect } from 'vitest';
import {
  matchProductForTakeatLine,
  matchSupplierForTakeatNfe,
  buildWeeklyItemsFromTakeatLines,
  createRegularizationDraftOrder,
  linkProductToTakeatSku,
  resolveRegularizationBuyer,
  REGULARIZATION_REASONS
} from './takeatIntegration';
import { AppDatabase, Product, Supplier, TakeatNfeImportRecord } from '../types';
import { normalizeDatabase } from './storage';

describe('Takeat Integration Rules & Matching', () => {
  const sampleProducts: Product[] = [
    {
      id: 'prod_1',
      name: 'QUEIJO MUSSARELA MUTUMILK 3,500 KG',
      category: 'Laticínios',
      unit: 'KG',
      takeatSku: '1',
      takeatBarcode: '97898963913019',
      supplierIds: ['sup_1'],
      history: []
    },
    {
      id: 'prod_2',
      name: 'FARINHA DE TRIGO T55',
      category: 'Farinhas',
      unit: 'KG',
      supplierIds: ['sup_2'],
      history: []
    }
  ];

  const sampleSuppliers: Supplier[] = [
    {
      id: 'sup_1',
      name: 'RIBERFOODS IMP. E DISTR. DE PRODUTOS ALIMENTICIOS LTDA'
    },
    {
      id: 'sup_2',
      name: 'MUSEU DA GULA DISTRIBUIDORA'
    }
  ];

  it('matches product by exact Takeat SKU when available', () => {
    const matched = matchProductForTakeatLine(
      {
        takeatSku: '1',
        productName: 'Mussarela qualquer'
      },
      sampleProducts
    );
    expect(matched?.id).toBe('prod_1');
  });

  it('matches product by barcode when available', () => {
    const matched = matchProductForTakeatLine(
      {
        takeatBarcode: '97898963913019',
        productName: 'Mussarela sem sku'
      },
      sampleProducts
    );
    expect(matched?.id).toBe('prod_1');
  });

  it('matches product by normalized name similarity as fallback', () => {
    const matched = matchProductForTakeatLine(
      {
        productName: 'Farinha de Trigo T55 Especial'
      },
      sampleProducts
    );
    expect(matched?.id).toBe('prod_2');
  });

  it('matches supplier by name similarity', () => {
    const matched = matchSupplierForTakeatNfe(
      {
        supplierName: 'Riberfoods Comercial Ltda'
      },
      sampleSuppliers
    );
    expect(matched?.id).toBe('sup_1');
  });

  it('reuses a previously confirmed supplier mapping by CNPJ before comparing names', () => {
    const matched = matchSupplierForTakeatNfe(
      { supplierName: 'Razão social diferente da nota', supplierDocument: '12.345.678/0001-90' },
      sampleSuppliers,
      [{
        id: 'prior_nfe',
        takeatNfeId: '100',
        restaurantId: '40695',
        accessKey: 'prior_key',
        issuedAt: '2026-10-08T00:00:00Z',
        supplierName: 'Nome fiscal anterior',
        supplierDocument: '12345678000190',
        supplierId: 'sup_2',
        totalAmount: 10,
        status: 'posted',
        importedAt: '2026-10-08T00:00:00Z',
        lines: []
      }]
    );
    expect(matched?.id).toBe('sup_2');
  });

  it('does not guess a supplier when name matching yields multiple candidates', () => {
    const matched = matchSupplierForTakeatNfe(
      { supplierName: 'Riberfoods Atacado' },
      [...sampleSuppliers, { id: 'sup_3', name: 'Riberfoods Comercial de Alimentos' }]
    );
    expect(matched).toBeUndefined();
  });

  it('keeps the responsible buyer name but only links the authenticated user when names match', () => {
    expect(resolveRegularizationBuyer('  CEO Kantine  ', 'user_1', 'CEO Kantine')).toEqual({
      buyerName: 'CEO Kantine',
      buyerId: 'user_1'
    });
    expect(resolveRegularizationBuyer('Comprador diferente', 'user_1', 'CEO Kantine')).toEqual({
      buyerName: 'Comprador diferente',
      buyerId: undefined
    });
    expect(resolveRegularizationBuyer('   ', 'user_1', 'CEO Kantine').buyerName).toBe('');
  });

  it('links Takeat SKU to a Kantine product in database', () => {
    const db = normalizeDatabase({ products: sampleProducts });
    const updated = linkProductToTakeatSku(db, 'prod_2', '9988', '789000111222');
    const target = updated.products.find((p) => p.id === 'prod_2');
    expect(target?.takeatSku).toBe('9988');
    expect(target?.takeatBarcode).toBe('789000111222');
  });

  it('creates a regularization draft order with required reason and does not mark it as received immediately', () => {
    const db = normalizeDatabase({
      products: sampleProducts,
      suppliers: sampleSuppliers
    });

    const sampleNfe: TakeatNfeImportRecord = {
      id: 'nfe_imp_1',
      takeatNfeId: '501',
      restaurantId: '40695',
      accessKey: '35261000000000000001550010000000011000000010',
      issuedAt: '2026-10-08T10:00:00Z',
      supplierName: 'Riberfoods Comercial Ltda',
      supplierId: 'sup_1',
      totalAmount: 150,
      status: 'pending_review',
      importedAt: '2026-10-08T10:05:00Z',
      lines: [
        {
          lineNumber: '1',
          takeatSku: '1',
          productName: 'QUEIJO MUSSARELA MUTUMILK 3,500 KG',
          unit: 'KG',
          quantity: 4,
          unitPrice: 37.5,
          totalPrice: 150
        }
      ]
    };

    const result = createRegularizationDraftOrder(db, {
      nfe: sampleNfe,
      buyerId: 'user_1',
      buyerName: 'CEO Kantine',
      regularizationReasonCode: 'ceo_purchase',
      regularizationReason: 'Compra feita pela CEO no atacado'
    });

    expect(result.purchaseOrder).toBeDefined();
    expect(result.purchaseOrder.source).toBe('regularization');
    expect(result.purchaseOrder.regularizationReasonCode).toBe('ceo_purchase');
    expect(result.purchaseOrder.regularizationReason).toBe('Compra feita pela CEO no atacado');
    expect(result.purchaseOrder.receiptStatus).toBe('pending');
    expect(result.updatedNfe.status).toBe('regularization_pending');
    expect(result.updatedNfe.purchaseOrderId).toBe(result.purchaseOrder.id);
  });
});
