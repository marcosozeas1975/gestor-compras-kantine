export type UnitOfMeasure = 'UN' | 'CX' | 'KG' | 'PCT' | 'LT' | 'L' | 'ML' | 'FD' | 'LATA' | 'MÇ';

export interface Supplier {
  id: string;
  name: string;
  /** CNPJ/CPF fiscal usado para reconhecer automaticamente o emissor de NF-e Takeat. */
  taxDocument?: string;
  contactName?: string;
  email?: string;
  /** Telefone/WhatsApp sem exigir código do país. */
  phone?: string;
  /** Condição comercial livre, por exemplo: à vista, 28 DDL, 30/60 dias. */
  paymentCondition?: string;
  /** Forma de pagamento livre, por exemplo: boleto, PIX ou cartão de crédito. */
  paymentMethod?: string;
  /** Prazo ou rotina de entrega livre, por exemplo: toda terça ou 3 dias úteis. */
  deliveryDeadline?: string;
}

export type ProductItemType = 'product' | 'subproduct';

export interface PurchaseHistoryEntry {
  id: string;
  date: string;
  weekLabel: string;
  purchaseOrderId?: string;
  quantityRequested?: number;
  quantityBought?: number;
  pricePaid?: number;
  supplierId?: string;
  requesterId?: string;
  requesterName?: string;
  buyerId?: string;
  buyerName?: string;
}

/** Produto aprovado e disponível no catálogo semanal. */
export interface Product {
  id: string;
  name: string;
  category: string;
  unit: UnitOfMeasure;
  /** Código/SKU do insumo no Takeat, usado no de-para das NF-e. */
  takeatSku?: string;
  /** Código de barras comercial informado no detalhe fiscal da Takeat. */
  takeatBarcode?: string;
  /** Classificação do item para compras e estoque. Produtos antigos são product. */
  itemType?: ProductItemType;
  /** Produto de origem, quando o item for um subproduto. */
  parentProductId?: string;
  /** Itens cadastrados na rotina de estoque não entram automaticamente na demanda de compras. */
  inventoryOnly?: boolean;
  /** Mantido apenas para compatibilidade com backups antigos. Novos produtos usam supplierIds. */
  defaultSupplierId?: string;
  /** Fornecedores que já foram vinculados/cotados para este produto. */
  supplierIds: string[];
  history: PurchaseHistoryEntry[];
}

/** Sugestão ainda não aprovada pelo gerente de compras. */
export interface PendingProductSuggestion {
  id: string;
  name: string;
  category: string;
  unit: UnitOfMeasure;
  supplierIds: string[];
  createdAt: string;
  submittedBy: 'manager' | 'buyer';
}

/** Relação explícita entre um produto aprovado e um fornecedor. */
export interface SupplierProductLink {
  id: string;
  productId: string;
  supplierId: string;
  linkedAt: string;
  source: 'manual' | 'imported' | 'purchase';
}

/** Registro de cotação, inclusive quando o fornecedor não foi escolhido. */
export interface QuoteHistoryEntry {
  id: string;
  productId: string;
  supplierId: string;
  date: string;
  unit: UnitOfMeasure;
  quantity?: number;
  price?: number;
  notes?: string;
  source: 'manual' | 'imported';
}

export type QuoteRequestStatus = 'sent' | 'awaiting_response' | 'responded' | 'converted';
export type QuoteResponseSource = 'manual' | 'text' | 'csv' | 'xlsx' | 'json' | 'pdf' | 'image-ocr';
export type QuoteLineMatchStatus = 'matched' | 'ambiguous' | 'unmatched';

export interface QuoteRequestItem {
  productId: string;
  productName: string;
  unit: UnitOfMeasure;
  quantity: number;
  /** Preço unitário opcional para converter a cotação diretamente em pedido. */
  unitPrice?: number;
  notes?: string;
}

export interface QuoteResponseLine {
  id: string;
  productId?: string;
  productName: string;
  unit: UnitOfMeasure;
  requestedQuantity?: number;
  quotedQuantity?: number;
  unitPrice?: number;
  totalPrice?: number;
  notes?: string;
  quoted: boolean;
  matchStatus: QuoteLineMatchStatus;
  confidence: number;
}

export interface QuoteResponseRecord {
  id: string;
  receivedAt: string;
  source: QuoteResponseSource;
  sourceFileName?: string;
  rawText: string;
  paymentCondition?: string;
  paymentMethod?: string;
  deliveryDeadline?: string;
  notes?: string;
  lines: QuoteResponseLine[];
}

export interface QuoteRequestRecord {
  id: string;
  supplierId: string;
  orderDate: string;
  createdAt: string;
  sentAt?: string;
  status: QuoteRequestStatus;
  /** Preenchido quando a resposta foi convertida em uma compra específica. */
  convertedPurchaseOrderId?: string;
  message: string;
  items: QuoteRequestItem[];
  response?: QuoteResponseRecord;
}

export type PurchaseOrderSource = 'weekly' | 'manual' | 'operational' | 'regularization';
/** Define se o pedido participa do fluxo de recebimento do estoque. */
export type PurchaseOrderReceiptStatus = 'pending' | 'partially_received' | 'received' | 'not_tracked';
export type PurchaseOrderStatus = 'active' | 'cancelled';

/** Registro imutável do pedido efetivamente realizado após negociação. */
export interface PurchaseOrderRecord {
  id: string;
  orderDate: string;
  recordedAt: string;
  weekLabel: string;
  supplierId?: string;
  source?: PurchaseOrderSource;
  /** Registro gerado a partir de uma NF-e da Takeat, quando aplicável. */
  takeatNfeImportId?: string;
  /** Motivo obrigatório dos pedidos de regularização. */
  regularizationReasonCode?: string;
  regularizationReason?: string;
  /** Cancelamento é lógico: o registro permanece disponível para auditoria. */
  orderStatus?: PurchaseOrderStatus;
  cancellationReason?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancelledByName?: string;
  /** Pedidos históricos antigos não devem virar recebimentos automaticamente. */
  receiptStatus?: PurchaseOrderReceiptStatus;
  totalAmount: number;
  items: Array<{
    /** Identidade da linha do pedido; diferencia o mesmo produto em linhas distintas. */
    lineId?: string;
    productId: string;
    productName: string;
    unit: UnitOfMeasure;
    quantityRequested?: number;
    quantityBought: number;
    pricePaid?: number;
    supplierId: string;
    requesterId?: string;
    requesterName?: string;
    buyerId?: string;
    buyerName?: string;
    notes?: string;
  }>;
}

export interface PurchaseReceiptItem {
  /** Linha exata do pedido atendida por este item do recebimento. */
  purchaseOrderItemId?: string;
  /** Produto/unidade do pedido usados para avançar o saldo, mesmo em caso de substituição na entrega. */
  orderProductId?: string;
  orderQuantityReceived?: number;
  orderConversionFactor?: number;
  /** Quantidade e unidade-base efetivamente lançadas no estoque após conversão. */
  stockQuantityReceived?: number;
  stockUnit?: UnitOfMeasure;
  stockConversionFactor?: number;
  receivedStockUnitPrice?: number;
  receivedLineTotal?: number;
  productId: string;
  productName: string;
  unit: UnitOfMeasure;
  quantityOrdered: number;
  quantityReceived: number;
  orderedUnitPrice?: number;
  receivedUnitPrice?: number;
  notes?: string;
}

export interface PurchaseReceiptRecord {
  id: string;
  purchaseOrderId: string;
  receivedDate: string;
  receivedAt: string;
  confirmedBy?: string;
  confirmedByName?: string;
  notes?: string;
  items: PurchaseReceiptItem[];
}

export type InventoryMovementType = 'purchase_receipt' | 'manual_issue' | 'inventory_adjustment';

export interface InventoryMovementRecord {
  id: string;
  productId: string;
  productName: string;
  unit: UnitOfMeasure;
  movementType: InventoryMovementType;
  quantityDelta: number;
  unitCost?: number;
  movementDate: string;
  referenceId?: string;
  /** Destino/consumo informado na baixa, por exemplo: produção de croissant. */
  destination?: string;
  /** Justificativa obrigatória para baixas manuais. */
  reason?: string;
  notes?: string;
  createdBy?: string;
  createdByName?: string;
}

export interface InventoryCountItem {
  productId: string;
  productName: string;
  unit: UnitOfMeasure;
  systemQuantity: number;
  countedQuantity: number;
  adjustmentQuantity: number;
  notes?: string;
}

export interface InventoryCountRecord {
  id: string;
  countedDate: string;
  countedAt: string;
  countedBy?: string;
  countedByName?: string;
  notes?: string;
  items: InventoryCountItem[];
}

export type TakeatNfeImportStatus = 'pending_review' | 'regularization_pending' | 'posted' | 'regularized' | 'ignored';
export type TakeatNfeResolutionType = 'purchase_order' | 'regularization';

export interface TakeatNfeImportLine {
  lineNumber: string;
  takeatSku?: string;
  takeatBarcode?: string;
  /** Descrição original e imutável informada na linha fiscal da NF-e. */
  nfeProductName?: string;
  /** Campos originais da NF-e preservados para auditoria após ajustes na conciliação. */
  nfeUnit?: UnitOfMeasure;
  nfeQuantity?: number;
  nfeUnitPrice?: number;
  productName: string;
  unit: UnitOfMeasure;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
  productId?: string;
  notes?: string;
}

/** Snapshot auditável da NF-e consultada na Takeat, sem guardar tokens. */
export interface TakeatNfeImportRecord {
  id: string;
  takeatNfeId: string;
  restaurantId: string;
  accessKey: string;
  number?: string;
  series?: string;
  issuedAt: string;
  receivedAt?: string;
  supplierName: string;
  supplierDocument?: string;
  supplierId?: string;
  totalAmount: number;
  status: TakeatNfeImportStatus;
  resolutionType?: TakeatNfeResolutionType;
  purchaseOrderId?: string;
  regularizationReasonCode?: string;
  regularizationReason?: string;
  buyerId?: string;
  buyerName?: string;
  lines: TakeatNfeImportLine[];
  importedAt: string;
  importedBy?: string;
  detailsFetchedAt?: string;
  notes?: string;
}

export interface ProductSuggestionExport {
  version: '1.0';
  type: 'product-suggestions';
  exportedAt: string;
  items: Array<PendingProductSuggestion & { supplierNames?: string[] }>;
}

export interface WeeklyOrderSelectionItem {
  productId: string;
  productName: string;
  category: string;
  unit: UnitOfMeasure;
  selected: boolean;
  /** Momento em que a necessidade foi incluída na lista dinâmica. */
  requestedAt?: string;
  /** Quantidade originalmente solicitada pela gerente, preservada durante a negociação. */
  requestedQuantity?: number;
  desiredQuantity?: number;
  lastPurchasedQuantity?: number;
  currentPrice?: number;
  supplierId?: string;
  /** Usuário que marcou o item na demanda; não é o comprador da compra. */
  requesterId?: string;
  requesterName?: string;
  buyerId?: string;
  buyerName?: string;
  notes?: string;
}

export interface WeeklyOrderExport {
  version: '1.0';
  exportedAt: string;
  generatedBy: 'manager' | 'admin';
  orderDate: string;
  title: string;
  items: Array<{
    productId: string;
    productName: string;
    category: string;
    unit: UnitOfMeasure;
    selected?: boolean;
    requestedAt?: string;
    desiredQuantity?: number;
    lastPurchasedQuantity?: number;
    requesterId?: string;
    requesterName?: string;
    notes?: string;
  }>;
}

export interface AppDatabase {
  /** Identifica a versão dos dados iniciais importados sem invalidar backups antigos. */
  dataVersion?: string;
  products: Product[];
  suppliers: Supplier[];
  /** Fornecedores removidos do cadastro ativo, preservados apenas para identificar históricos antigos. */
  archivedSuppliers: Supplier[];
  categories: string[];
  pendingProductSuggestions: PendingProductSuggestion[];
  supplierProductLinks: SupplierProductLink[];
  quoteHistory: QuoteHistoryEntry[];
  quoteRequests: QuoteRequestRecord[];
  /** Escolha atual do usuário: productId -> quote response line id. */
  selectedQuoteLines: Record<string, string>;
  purchaseOrders: PurchaseOrderRecord[];
  purchaseReceipts: PurchaseReceiptRecord[];
  inventoryMovements: InventoryMovementRecord[];
  inventoryCounts: InventoryCountRecord[];
  takeatNfeImports: TakeatNfeImportRecord[];
  weeklyDemand?: {
    id: string;
    orderDate: string;
    title: string;
    status: 'draft' | 'sent' | 'received' | 'closed';
    generatedBy?: string;
    updatedAt: string;
    items: WeeklyOrderSelectionItem[];
  };
}
