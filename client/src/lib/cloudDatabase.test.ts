import { describe, expect, it } from 'vitest';
import type { AppDatabase, Product, QuoteRequestRecord, QuoteResponseRecord, Supplier, WeeklyOrderSelectionItem } from '../types';
import { buildPurchaseOrderCloudRow, buildPurchaseOrderItemCloudRows, buildQuoteProductCloudRows, buildQuoteRequestCloudRow, buildQuoteRequestItemCloudRows, buildStableChildIds, findStaleIds, normalizeLegacyPurchaseOrderSource, toNullableUuid } from './cloudDatabase';
import { buildQuoteRequestItems, calculateQuoteItemTotal, calculateQuoteItemUnitPrice, confirmPurchaseReceipt, createQuoteRequest, deleteQuoteRequest, demandNeedsIdentityRepair, isWeeklyOrderItemSelected, markQuoteRequestConverted, mergeWeeklyDemandSnapshots, normalizeDatabase, recordFinalPurchase, saveQuoteResponse, sortPurchaseHistory, updateQuoteRequestItems, updateQuoteRequestMessage, withActiveWeeklyDemand } from './storage';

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

  it('descarta identificadores de usuário que não são UUIDs do Supabase', () => {
    expect(toNullableUuid('not-a-uuid')).toBeNull();
    expect(toNullableUuid('')).toBeNull();
    expect(toNullableUuid('550e8400-e29b-41d4-a716-446655440000')).toBe('550e8400-e29b-41d4-a716-446655440000');
  });

  it('mapeia cabeçalho e itens de cotação para payloads persistíveis no Supabase', () => {
    const request: QuoteRequestRecord = {
      id: 'quote_request_test',
      supplierId: 'supplier_test',
      orderDate: '2026-10-13',
      createdAt: '2026-10-13T12:00:00.000Z',
      status: 'sent',
      message: 'Favor enviar proposta',
      items: [
        { productId: 'product_a', productName: 'Produto A', unit: 'KG', quantity: 2.5, unitPrice: 12.34, notes: 'entrega urgente' },
        { productId: 'product_b', productName: 'Produto B', unit: 'UN', quantity: 3 },
        { productId: 'product_c', productName: 'Produto C', unit: 'KG', quantity: 3, unitPrice: 10 / 3 }
      ]
    };
    const cloudUserId = '550e8400-e29b-41d4-a716-446655440000';

    expect(buildQuoteRequestCloudRow(request, cloudUserId)).toMatchObject({
      id: 'quote_request_test', supplier_id: 'supplier_test', order_date: '2026-10-13',
      status: 'sent', message: 'Favor enviar proposta', created_by: cloudUserId
    });
    expect(buildQuoteRequestItemCloudRows(request)).toEqual([
      {
        id: 'quote_request_test_product_a_0', quote_request_id: 'quote_request_test',
        product_id: 'product_a', product_name_snapshot: 'Produto A', unit: 'KG',
        quantity: 2.5, unit_price: 12.34, notes: 'entrega urgente'
      },
      {
        id: 'quote_request_test_product_b_1', quote_request_id: 'quote_request_test',
        product_id: 'product_b', product_name_snapshot: 'Produto B', unit: 'UN',
        quantity: 3, unit_price: null, notes: null
      },
      {
        id: 'quote_request_test_product_c_2', quote_request_id: 'quote_request_test',
        product_id: 'product_c', product_name_snapshot: 'Produto C', unit: 'KG',
        quantity: 3, unit_price: 10 / 3, notes: null
      }
    ]);
  });

  it('prepara apenas os produtos existentes usados pelos itens da cotação, sem IDs duplicados', () => {
    const products: Product[] = [
      { id: 'product_a', name: 'Produto A', category: 'Limpeza', unit: 'KG', supplierIds: [], history: [] },
      { id: 'product_b', name: 'Produto B', category: 'Bebidas', unit: 'UN', supplierIds: [], history: [] },
      { id: 'product_a', name: 'Produto A duplicado', category: 'Geral', unit: 'UN', supplierIds: [], history: [] }
    ];

    expect(buildQuoteProductCloudRows(products, ['product_a', 'product_missing', 'product_a'])).toEqual([
      { id: 'product_a', name: 'Produto A', category: 'Limpeza', unit: 'KG' }
    ]);
  });

  it('rebaixa regularization para manual somente no payload de schema antigo', () => {
    expect(normalizeLegacyPurchaseOrderSource('regularization', true)).toBe('manual');
    expect(normalizeLegacyPurchaseOrderSource('regularization', false)).toBe('regularization');
    expect(normalizeLegacyPurchaseOrderSource('operational', true)).toBe('operational');
  });

  it('gera IDs distintos quando o snapshot possui o mesmo produto mais de uma vez', () => {
    expect(buildStableChildIds('demand_1', ['prod_1', 'prod_1', 'prod_2', 'prod_1'])).toEqual([
      'demand_1_prod_1',
      'demand_1_prod_1_1',
      'demand_1_prod_2',
      'demand_1_prod_1_2'
    ]);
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
      requestedAt: '2026-10-05T09:30:00.000Z',
      desiredQuantity: 10,
      currentPrice: 12.5,
      supplierId: 'sup_test_1',
      requesterId: 'requester_test_1',
      requesterName: 'Produção Teste',
      buyerId: 'buyer_test_1',
      buyerName: 'Coordenadora Teste'
    };

    const { db: updatedDb, purchaseOrder } = recordFinalPurchase(db, {
      date: '2026-09-30',
      source: 'operational',
      supplierId: 'sup_test_1',
      items: [item]
    });

    expect(purchaseOrder.totalAmount).toBe(125);
    expect(purchaseOrder.source).toBe('operational');
    expect(purchaseOrder.weekLabel).toBe('Lista dinâmica de 30/09');
    expect(updatedDb.purchaseOrders).toHaveLength(1);
    expect(updatedDb.products[0].history).toHaveLength(1);
    expect(updatedDb.products[0].history[0]).toMatchObject({
      quantityBought: 10,
      pricePaid: 12.5,
      supplierId: 'sup_test_1',
      requesterId: 'requester_test_1',
      requesterName: 'Produção Teste',
      buyerId: 'buyer_test_1',
      buyerName: 'Coordenadora Teste'
    });
    expect(purchaseOrder.items[0]).toMatchObject({
      requesterId: 'requester_test_1',
      requesterName: 'Produção Teste',
      buyerId: 'buyer_test_1',
      buyerName: 'Coordenadora Teste'
    });
  });

  it('monta pedido operacional sem depender de uma demanda semanal', () => {
    const order = {
      id: 'purchase_operational_1',
      orderDate: '2026-10-06',
      recordedAt: '2026-10-06T15:00:00.000Z',
      weekLabel: '',
      supplierId: 'sup_test_1',
      source: 'operational' as const,
      receiptStatus: 'pending' as const,
      totalAmount: 25,
      items: [{
        productId: 'prod_test_1',
        productName: 'Produto Teste',
        unit: 'UN' as const,
        quantityRequested: 2,
        quantityBought: 2,
        pricePaid: 12.5,
        supplierId: 'sup_test_1'
      }]
    };

    expect(buildPurchaseOrderCloudRow(order, 'not-a-uuid')).toMatchObject({
      id: 'purchase_operational_1',
      week_label: 'Compra operacional de 06/10/2026',
      source: 'operational',
      receipt_status: 'pending',
      created_by: null
    });
    expect(buildPurchaseOrderItemCloudRows(order)).toMatchObject([{
      id: 'purchase_operational_1_prod_test_1',
      purchase_order_id: 'purchase_operational_1',
      quantity_bought: 2,
      supplier_id: 'sup_test_1'
    }]);

    const legacyRow = buildPurchaseOrderCloudRow({ ...order, source: undefined, receiptStatus: undefined });
    expect(legacyRow).toMatchObject({ source: 'weekly', receipt_status: 'not_tracked' });
    const cancelledRow = buildPurchaseOrderCloudRow({
      ...order,
      orderStatus: 'cancelled',
      cancellationReason: 'Pedido duplicado',
      cancelledAt: '2026-10-06T16:00:00.000Z',
      cancelledBy: '5307671e-8d38-44f0-baf8-63429a70bbd8',
      cancelledByName: 'Compras'
    });
    expect(cancelledRow).toMatchObject({
      order_status: 'cancelled',
      cancellation_reason: 'Pedido duplicado',
      cancelled_at: '2026-10-06T16:00:00.000Z',
      cancelled_by: '5307671e-8d38-44f0-baf8-63429a70bbd8',
      cancelled_by_name_snapshot: 'Compras'
    });
  });

  it('preserva identidade, quantidade e preço de linhas duplicadas ao montar payload cloud', () => {
    const order = {
      id: 'purchase_duplicate_lines',
      orderDate: '2026-10-10',
      recordedAt: '2026-10-10T10:00:00.000Z',
      weekLabel: 'Lista dinâmica',
      supplierId: 'sup_test_1',
      source: 'operational' as const,
      receiptStatus: 'pending' as const,
      totalAmount: 330,
      items: [
        { lineId: 'purchase_duplicate_lines_prod_test_1', productId: 'prod_test_1', productName: 'Mel', unit: 'KG' as const, quantityBought: 8, pricePaid: 35, supplierId: 'sup_test_1' },
        { lineId: 'purchase_duplicate_lines_prod_test_1_1', productId: 'prod_test_1', productName: 'Mel', unit: 'KG' as const, quantityBought: 1, pricePaid: 50, supplierId: 'sup_test_1' }
      ]
    };

    expect(buildPurchaseOrderItemCloudRows(order)).toMatchObject([
      { id: 'purchase_duplicate_lines_prod_test_1', product_id: 'prod_test_1', quantity_bought: 8, price_paid: 35 },
      { id: 'purchase_duplicate_lines_prod_test_1_1', product_id: 'prod_test_1', quantity_bought: 1, price_paid: 50 }
    ]);
  });

  it('preserva a lista de pendências atual ao confirmar recebimento', () => {
    const supplier: Supplier = { id: 'sup_test_1', name: 'Fornecedor Teste' };
    const products: Product[] = [
      { id: 'prod_mel', name: 'Mel', category: 'Preparos', unit: 'KG', supplierIds: [supplier.id], history: [] },
      { id: 'prod_arroz', name: 'Arroz', category: 'Geral', unit: 'KG', supplierIds: [supplier.id], history: [] }
    ];
    const base = normalizeDatabase({ suppliers: [supplier], products });
    const melItem: WeeklyOrderSelectionItem = {
      productId: 'prod_mel', productName: 'Mel', category: 'Preparos', unit: 'KG', selected: true,
      desiredQuantity: 2, requestedAt: '2026-10-06T09:00:00.000Z', supplierId: supplier.id
    };
    const riceItem: WeeklyOrderSelectionItem = {
      productId: 'prod_arroz', productName: 'Arroz', category: 'Geral', unit: 'KG', selected: true,
      desiredQuantity: 5, requestedAt: '2026-10-06T09:01:00.000Z', supplierId: supplier.id
    };
    const { db: withOrder, purchaseOrder } = recordFinalPurchase(base, {
      date: '2026-10-06', source: 'operational', supplierId: supplier.id, items: [melItem]
    });
    const synchronized = withActiveWeeklyDemand(withOrder, { date: '2026-10-06', items: [riceItem] });
    const result = confirmPurchaseReceipt(synchronized, {
      purchaseOrder,
      receivedDate: '2026-10-06',
      items: [{ productId: 'prod_mel', productName: 'Mel', unit: 'KG', quantityOrdered: 2, quantityReceived: 2 }]
    });

    expect(result.db.weeklyDemand?.items.map((item) => item.productId)).toEqual(['prod_arroz']);
  });

  it('preserva a demanda semanal online durante a normalização', () => {
    const normalized = normalizeDatabase({
      weeklyDemand: {
        id: 'weekly_demand_active',
        orderDate: '2026-09-30',
        title: 'Pedido da Semana',
        status: 'draft',
        updatedAt: '2026-09-30T12:00:00.000Z',
        items: [{
          productId: 'prod_test_1',
          productName: 'Produto Teste',
          category: 'Limpeza',
          unit: 'UN',
          selected: true,
          desiredQuantity: 4,
          requesterId: 'requester_test_1',
          requesterName: 'Produção Teste',
          notes: 'urgente'
        }]
      }
    });

    expect(normalized.weeklyDemand?.items[0]).toMatchObject({
      productId: 'prod_test_1',
      desiredQuantity: 4,
      requesterId: 'requester_test_1',
      requesterName: 'Produção Teste',
      notes: 'urgente'
    });
  });

  it('considera a marcação explícita mesmo sem quantidade ou observação', () => {
    expect(isWeeklyOrderItemSelected({ selected: true })).toBe(true);
    expect(isWeeklyOrderItemSelected({ selected: false, desiredQuantity: 5 })).toBe(false);
    expect(isWeeklyOrderItemSelected({ desiredQuantity: 5 })).toBe(true);
  });

  it('identifica sugestões rejeitadas mesmo quando não sobra nenhuma pendente', () => {
    expect(findStaleIds(['suggestion_rejected'], [])).toEqual(['suggestion_rejected']);
    expect(findStaleIds(['suggestion_rejected', 'suggestion_pending'], ['suggestion_pending']))
      .toEqual(['suggestion_rejected']);
  });

  it('ordena o histórico de preços pela data real, do mais recente ao mais antigo', () => {
    const ordered = sortPurchaseHistory([
      { id: 'old', date: '2026-05-20', weekLabel: 'Semana 21' },
      { id: 'new', date: '2026-09-28', weekLabel: 'Semana de 28/09' },
      { id: 'middle', date: '2026-06-25', weekLabel: 'Semana 26' }
    ]);

    expect(ordered.map((entry) => entry.id)).toEqual(['new', 'middle', 'old']);
  });

  it('preserva o requisitante local quando o snapshot remoto ainda não tem a coluna', () => {
    const remote: AppDatabase['weeklyDemand'] = {
      id: 'weekly_demand_active',
      orderDate: '2026-10-01',
      title: 'Pedido da Semana',
      status: 'draft',
      updatedAt: '2026-10-01T12:00:00.000Z',
      items: [{
        productId: 'prod_test_1',
        productName: 'Produto Teste',
        category: 'Limpeza',
        unit: 'UN',
        selected: true,
        desiredQuantity: 4
      }]
    };
    const local: AppDatabase['weeklyDemand'] = {
      ...remote,
      updatedAt: '2026-10-01T11:59:00.000Z',
      items: [{
        ...remote.items[0],
        supplierId: 'supplier_test_1',
        requesterId: 'requester_test_1',
        requesterName: 'Marcos'
      }]
    };

    expect(mergeWeeklyDemandSnapshots(remote, local)?.items[0]).toMatchObject({
      requesterId: 'requester_test_1',
      requesterName: 'Marcos',
      supplierId: 'supplier_test_1'
    });
    expect(demandNeedsIdentityRepair(remote, mergeWeeklyDemandSnapshots(remote, local))).toBe(true);
  });

  it('preserva o preço digitado quando o snapshot remoto ainda não o devolve', () => {
    const remote: AppDatabase['weeklyDemand'] = {
      id: 'weekly_demand_active',
      orderDate: '2026-10-05',
      title: 'Pedido da Semana',
      status: 'draft',
      updatedAt: '2026-10-05T12:00:02.000Z',
      items: [{
        productId: 'prod_test_1',
        productName: 'Produto Teste',
        category: 'Limpeza',
        unit: 'UN',
        selected: true,
        desiredQuantity: 4,
        supplierId: 'supplier_test_1'
      }]
    };
    const local: AppDatabase['weeklyDemand'] = {
      ...remote,
      updatedAt: '2026-10-05T12:00:00.000Z',
      items: [{
        ...remote.items[0],
        currentPrice: 18.75
      }]
    };

    expect(mergeWeeklyDemandSnapshots(remote, local)?.items[0]).toMatchObject({
      currentPrice: 18.75,
      supplierId: 'supplier_test_1'
    });

    const remotelyCleared = {
      ...remote,
      items: [{ ...remote.items[0], currentPrice: undefined }]
    };
    expect(mergeWeeklyDemandSnapshots(remotelyCleared, local)?.items[0].currentPrice).toBeUndefined();
  });

  it('não apaga uma seleção local quando o cloud chega vazio durante a gravação', () => {
    const local: AppDatabase['weeklyDemand'] = {
      id: 'weekly_demand_active',
      orderDate: '2026-10-01',
      title: 'Pedido da Semana',
      status: 'draft',
      updatedAt: '2026-10-01T12:00:00.000Z',
      items: [{
        productId: 'prod_test_2',
        productName: 'Outro Produto',
        category: 'Bebidas',
        unit: 'KG',
        selected: true,
        desiredQuantity: 1,
        requesterName: 'Marcos'
      }]
    };
    const remote = { ...local, updatedAt: '2026-10-01T12:00:02.000Z', items: [] };

    expect(mergeWeeklyDemandSnapshots(remote, local)?.items).toHaveLength(1);
  });

  it('permite apagar cotação sem retorno e também cotação respondida', () => {
    const base = normalizeDatabase({ suppliers: [{ id: 'supplier_test_1', name: 'Fornecedor Teste' }] });
    const created = createQuoteRequest(base, {
      supplierId: 'supplier_test_1',
      orderDate: '2026-10-02',
      message: 'Cotação de teste',
      items: []
    });

    expect(deleteQuoteRequest(created.db, created.quoteRequest.id).quoteRequests).toHaveLength(0);

    const response: QuoteResponseRecord = {
      id: 'response_test_1',
      receivedAt: '2026-10-02T12:00:00.000Z',
      source: 'text',
      rawText: 'Retorno de teste',
      lines: []
    };
    const responded = saveQuoteResponse({
      ...created.db,
      selectedQuoteLines: { prod_test_1: 'line_to_remove', prod_test_2: 'line_to_keep' }
    }, created.quoteRequest.id, {
      ...response,
      lines: [
        { id: 'line_to_remove', productId: 'prod_test_1', productName: 'Produto Teste', unit: 'UN', quoted: true, matchStatus: 'matched', confidence: 1 }
      ]
    });
    const deleted = deleteQuoteRequest(responded, created.quoteRequest.id);
    expect(deleted.quoteRequests).toHaveLength(0);
    expect(deleted.selectedQuoteLines).toEqual({ prod_test_2: 'line_to_keep' });
  });

  it('mantém cotações abertas de fornecedores diferentes simultaneamente', () => {
    const base = normalizeDatabase({
      suppliers: [
        { id: 'supplier_riberfoods', name: 'Riberfoods' },
        { id: 'supplier_museu', name: 'Museu da Gula' }
      ]
    });
    const first = createQuoteRequest(base, {
      supplierId: 'supplier_riberfoods',
      orderDate: '2026-10-05',
      message: 'Cotação Riberfoods',
      items: [{ productId: 'prod_a', productName: 'Açúcar', unit: 'KG', quantity: 10 }]
    });
    const second = createQuoteRequest(first.db, {
      supplierId: 'supplier_museu',
      orderDate: '2026-10-05',
      message: 'Cotação Museu da Gula',
      items: [{ productId: 'prod_b', productName: 'Chocolate', unit: 'KG', quantity: 5 }]
    });

    expect(second.db.quoteRequests).toHaveLength(2);
    expect(second.db.purchaseOrders).toHaveLength(0);
    expect(second.db.quoteRequests.map((request) => request.supplierId)).toEqual([
      'supplier_riberfoods',
      'supplier_museu'
    ]);
    expect(second.db.quoteRequests.find((request) => request.supplierId === 'supplier_riberfoods')?.items[0].productName)
      .toBe('Açúcar');
  });

  it('consome a cotação de origem ao convertê-la em pedido, preservando o histórico', () => {
    const base = normalizeDatabase({ suppliers: [{ id: 'supplier_test_1', name: 'Fornecedor Teste' }] });
    const created = createQuoteRequest(base, {
      supplierId: 'supplier_test_1',
      orderDate: '2026-10-06',
      message: 'Cotação sem retorno',
      items: [{ productId: 'prod_test_1', productName: 'Produto Teste', unit: 'UN', quantity: 2 }]
    });
    const converted = markQuoteRequestConverted(created.db, created.quoteRequest.id, 'purchase_test_1');

    expect(converted.quoteRequests).toHaveLength(1);
    expect(converted.quoteRequests[0]).toMatchObject({
      status: 'converted',
      convertedPurchaseOrderId: 'purchase_test_1',
      message: 'Cotação sem retorno'
    });
  });

  it('edita a mensagem da cotação sem perder seu status ou retorno', () => {
    const base = normalizeDatabase({ suppliers: [{ id: 'supplier_test_1', name: 'Fornecedor Teste' }] });
    const created = createQuoteRequest(base, {
      supplierId: 'supplier_test_1',
      orderDate: '2026-10-05',
      message: 'Mensagem original',
      items: [{ productId: 'prod_test_1', productName: 'Produto Teste', unit: 'UN', quantity: 2 }]
    });
    const edited = updateQuoteRequestMessage(created.db, created.quoteRequest.id, 'Mensagem editada');
    expect(edited.quoteRequests[0]).toMatchObject({
      id: created.quoteRequest.id,
      message: 'Mensagem editada',
      status: 'sent'
    });

    const editedItems = updateQuoteRequestItems(edited, created.quoteRequest.id, [{
      productId: 'prod_test_1',
      productName: 'Produto renomeado',
      unit: 'KG',
      quantity: 3,
      unitPrice: 18.75,
      notes: 'entregar cedo'
    }]);
    expect(editedItems.quoteRequests[0].items[0]).toMatchObject({
      productName: 'Produto renomeado',
      unit: 'KG',
      quantity: 3,
      unitPrice: 18.75,
      notes: 'entregar cedo'
    });
  });

  it('monta a cotação com todos os itens selecionados, inclusive sem preço', () => {
    const items: WeeklyOrderSelectionItem[] = [
      {
        productId: 'prod_1',
        productName: 'Produto com preço',
        category: 'Geral',
        unit: 'UN',
        selected: true,
        desiredQuantity: 2,
        currentPrice: 10
      },
      {
        productId: 'prod_2',
        productName: 'Produto ainda sem preço',
        category: 'Geral',
        unit: 'KG',
        selected: true,
        requestedQuantity: 5,
        desiredQuantity: undefined,
        currentPrice: undefined
      },
      {
        productId: 'prod_3',
        productName: 'Item desmarcado',
        category: 'Geral',
        unit: 'UN',
        selected: false,
        desiredQuantity: 1
      }
    ];

    expect(buildQuoteRequestItems(items)).toEqual([
      expect.objectContaining({ productId: 'prod_1', quantity: 2, unitPrice: 10 }),
      expect.objectContaining({ productId: 'prod_2', quantity: 5 })
    ]);
    expect(buildQuoteRequestItems(items)[1]).not.toHaveProperty('unitPrice');
  });

  it('calcula o total de cada item cotado e trata preço ausente como sem total', () => {
    expect(calculateQuoteItemTotal({ quantity: 3, unitPrice: 20 })).toBe(60);
    expect(calculateQuoteItemTotal({ quantity: 2.5, unitPrice: 4.2 })).toBe(10.5);
    expect(calculateQuoteItemTotal({ quantity: 3, unitPrice: undefined })).toBe(0);
    expect(calculateQuoteItemTotal({ quantity: 0, unitPrice: 20 })).toBe(0);
    expect(calculateQuoteItemTotal({ quantity: 1e308, unitPrice: 1e308 })).toBe(0);
  });

  it('calcula o unitário a partir do total da linha sem arredondar e rejeita quantidade inválida', () => {
    expect(calculateQuoteItemUnitPrice(10.5, 2.5)).toBe(4.2);
    expect(calculateQuoteItemUnitPrice(10, 3)).toBe(10 / 3);
    expect(calculateQuoteItemUnitPrice(10, 0)).toBeUndefined();
    expect(calculateQuoteItemUnitPrice(10, -1)).toBeUndefined();
    expect(calculateQuoteItemUnitPrice(10, Number.NaN)).toBeUndefined();
    expect(calculateQuoteItemUnitPrice(Number.POSITIVE_INFINITY, 2)).toBeUndefined();
    expect(calculateQuoteItemUnitPrice(1e308, 1e-308)).toBeUndefined();
  });

  it('atualiza o total da linha a partir do preço unitário e mantém o unitário calculado ao persistir', () => {
    const unitPrice = calculateQuoteItemUnitPrice(10, 3);
    expect(unitPrice).toBe(10 / 3);
    expect(calculateQuoteItemTotal({ quantity: 3, unitPrice })).toBe(10);
  });
});
