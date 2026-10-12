import { describe, it, expect } from 'vitest';
import {
  matchProductForTakeatLine,
  matchSupplierForTakeatNfe,
  resolveOrCreateSupplierFromTakeatNfe,
  buildWeeklyItemsFromTakeatLines,
  updateTakeatLineQuantity,
  linkTakeatLineToProduct,
  createRegularizationDraftOrder,
  linkProductToTakeatSku,
  resolveRegularizationBuyer,
  REGULARIZATION_REASONS
} from './takeatIntegration';
import { AppDatabase, Product, Supplier, TakeatNfeImportRecord } from '../types';
import { deletePurchaseOrder, normalizeDatabase, restoreTakeatNfeAfterRegularizationDelete } from './storage';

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

  it('recalculates unit price from the unchanged invoice line total when quantity changes', () => {
    const line = {
      lineNumber: '1',
      productName: 'Farinha de trigo fiscal',
      unit: 'KG' as const,
      quantity: 4,
      unitPrice: 30,
      totalPrice: 120
    };

    expect(updateTakeatLineQuantity(line, 5)).toMatchObject({
      quantity: 5,
      unitPrice: 24,
      totalPrice: 120
    });
    expect(updateTakeatLineQuantity(line, 0)).toBe(line);
    expect(updateTakeatLineQuantity({ ...line, totalPrice: 10, unitPrice: 10, quantity: 1 }, 3).unitPrice).toBeCloseTo(10 / 3, 10);
  });

  it('preserves the NF-e description and fiscal total when a different catalog product is linked', () => {
    const linked = linkTakeatLineToProduct({
      lineNumber: '2',
      productName: 'Descrição fiscal original',
      unit: 'UN',
      quantity: 2,
      unitPrice: 7.5,
      totalPrice: 15
    }, sampleProducts[1]);

    expect(linked).toMatchObject({
      nfeProductName: 'Descrição fiscal original',
      productId: 'prod_2',
      productName: 'FARINHA DE TRIGO T55',
      unit: 'KG',
      quantity: 2,
      totalPrice: 15
    });
  });

  it('uses the manually reconciled unit, quantity and recalculated price in purchase items', () => {
    const items = buildWeeklyItemsFromTakeatLines([{
      lineNumber: '3',
      nfeProductName: 'Produto descrito na nota',
      productName: sampleProducts[1].name,
      productId: sampleProducts[1].id,
      unit: 'UN',
      quantity: 5,
      unitPrice: 24,
      totalPrice: 120
    }], sampleProducts, 'sup_2');

    expect(items[0]).toMatchObject({
      productId: 'prod_2',
      unit: 'UN',
      desiredQuantity: 5,
      requestedQuantity: 5,
      currentPrice: 24
    });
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

  it('matches the registered tax document before names', () => {
    const suppliers = [
      { id: 'sup_fiscal', name: 'Razão Social Oficial', taxDocument: '12.345.678/0001-90' },
      { id: 'sup_name', name: 'Fornecedor que parece igual' }
    ];
    const matched = matchSupplierForTakeatNfe(
      { supplierName: 'Fornecedor que parece igual', supplierDocument: '12345678000190' },
      suppliers
    );
    expect(matched?.id).toBe('sup_fiscal');
  });

  it('creates a supplier from the invoice name and CNPJ when there is no safe match', () => {
    const resolved = resolveOrCreateSupplierFromTakeatNfe(
      { supplierName: 'Nova Distribuidora Ltda', supplierDocument: '12.345.678/0001-90' },
      sampleSuppliers
    );
    expect(resolved.created).toBe(true);
    expect(resolved.supplier.name).toBe('Nova Distribuidora Ltda');
    expect(resolved.supplier.taxDocument).toBe('12.345.678/0001-90');
    expect(resolved.supplier.id).toBe('sup_takeat_12345678000190');
  });

  it('backfills a matched supplier tax document and never fuzzy-matches when a conflicting document is present', () => {
    const backfilled = resolveOrCreateSupplierFromTakeatNfe(
      { supplierName: sampleSuppliers[0].name, supplierDocument: '12.345.678/0001-90' },
      sampleSuppliers
    );
    expect(backfilled.created).toBe(false);
    expect(backfilled.updated).toBe(true);
    expect(backfilled.supplier.id).toBe('sup_1');
    expect(backfilled.supplier.taxDocument).toBe('12.345.678/0001-90');

    const differentTaxDocument = resolveOrCreateSupplierFromTakeatNfe(
      { supplierName: 'Riberfoods Comercial Ltda', supplierDocument: '99.999.999/0001-99' },
      sampleSuppliers
    );
    expect(differentTaxDocument.created).toBe(true);
    expect(differentTaxDocument.supplier.id).not.toBe('sup_1');
    const conflict = matchSupplierForTakeatNfe(
      { supplierName: 'Riberfoods Comercial Ltda', supplierDocument: '99.999.999/0001-99' },
      sampleSuppliers.map((supplier) => ({ ...supplier, taxDocument: '11.111.111/0001-11' }))
    );
    expect(conflict).toBeUndefined();
  });

  it('requires a valid fiscal document before creating a new supplier automatically', () => {
    expect(() => resolveOrCreateSupplierFromTakeatNfe(
      { supplierName: 'Fornecedor sem CNPJ' },
      []
    )).toThrow(/CNPJ\/CPF/);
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

  it('creates a real inventory-only product when a saved NF line has a stale or missing catalog link', () => {
    const db = normalizeDatabase({
      products: sampleProducts,
      suppliers: sampleSuppliers
    });
    const nfe: TakeatNfeImportRecord = {
      id: 'nfe_import_stale_product',
      takeatNfeId: 'NF-STALE-1',
      restaurantId: 'restaurant_1',
      accessKey: 'access-key-stale-product',
      issuedAt: '2026-10-08T10:00:00Z',
      supplierName: 'MUSEU DA GULA DISTRIBUIDORA',
      supplierId: 'sup_2',
      totalAmount: 42,
      status: 'pending_review',
      importedAt: '2026-10-08T10:05:00Z',
      lines: [{
        lineNumber: '1',
        productId: '1000 Cartao de Visita 48x88mm em Couche Fosco 300g (1)',
        productName: '1000 Cartao de Visita 48x88mm em Couche Fosco 300g',
        unit: 'UN',
        quantity: 2,
        unitPrice: 21,
        totalPrice: 42
      }]
    };

    const result = createRegularizationDraftOrder(db, {
      nfe,
      buyerName: 'Responsável da compra',
      regularizationReasonCode: 'ceo_purchase',
      regularizationReason: 'Compra feita pela CEO'
    });
    const orderLine = result.purchaseOrder.items[0];
    const stockProduct = result.db.products.find((product) => product.id === orderLine.productId);

    expect(stockProduct).toBeDefined();
    expect(stockProduct?.name).toBe('1000 Cartao de Visita 48x88mm em Couche Fosco 300g');
    expect(stockProduct?.inventoryOnly).toBe(true);
    expect(stockProduct?.id).not.toBe(nfe.lines[0].productId);
    expect(orderLine.productId).toBe(stockProduct?.id);
    expect(result.updatedNfe.lines[0].productId).toBe(stockProduct?.id);
  });

  it('returns an NF-e to review after deleting an unreceived regularization order', () => {
    const nfe: TakeatNfeImportRecord = {
      id: 'nfe_import_to_delete',
      takeatNfeId: 'NF-77',
      restaurantId: 'restaurant_1',
      accessKey: 'access-key-77',
      number: '77',
      issuedAt: '2026-10-10T10:00:00Z',
      supplierName: 'Fornecedor regularizado',
      supplierId: 'sup_1',
      totalAmount: 100,
      status: 'regularization_pending',
      resolutionType: 'regularization',
      purchaseOrderId: 'order_regularization_to_delete',
      regularizationReasonCode: 'ceo_purchase',
      regularizationReason: 'Compra feita pela CEO',
      buyerId: 'buyer_1',
      buyerName: 'CEO Kantine',
      lines: [],
      importedAt: '2026-10-10T10:05:00Z'
    };
    const order = {
      id: nfe.purchaseOrderId!,
      orderDate: '2026-10-10',
      recordedAt: '2026-10-10T10:05:00Z',
      weekLabel: 'Regularização NF-e 77',
      supplierId: 'sup_1',
      source: 'regularization' as const,
      takeatNfeImportId: nfe.id,
      orderStatus: 'active' as const,
      receiptStatus: 'pending' as const,
      totalAmount: 100,
      items: []
    };
    const db = normalizeDatabase({ products: sampleProducts, suppliers: sampleSuppliers, purchaseOrders: [order], takeatNfeImports: [nfe] });
    const deleted = deletePurchaseOrder(db, order.id);
    const restored = restoreTakeatNfeAfterRegularizationDelete(deleted.db, deleted.purchaseOrder!);

    expect(restored.purchaseOrders).toHaveLength(0);
    expect(restored.takeatNfeImports[0]).toMatchObject({
      id: nfe.id,
      status: 'pending_review',
      resolutionType: undefined,
      purchaseOrderId: undefined,
      supplierId: undefined,
      regularizationReason: undefined,
      buyerId: undefined
    });
  });
});
