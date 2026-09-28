export type UnitOfMeasure = 'UN' | 'CX' | 'KG' | 'PCT' | 'LT' | 'L' | 'ML' | 'FD' | 'LATA' | 'MÇ';

export interface Supplier {
  id: string;
  name: string;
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

export interface PurchaseHistoryEntry {
  id: string;
  date: string;
  weekLabel: string;
  purchaseOrderId?: string;
  quantityRequested?: number;
  quantityBought?: number;
  pricePaid?: number;
  supplierId?: string;
}

/** Produto aprovado e disponível no catálogo semanal. */
export interface Product {
  id: string;
  name: string;
  category: string;
  unit: UnitOfMeasure;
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

/** Registro imutável do pedido efetivamente realizado após negociação. */
export interface PurchaseOrderRecord {
  id: string;
  orderDate: string;
  recordedAt: string;
  weekLabel: string;
  totalAmount: number;
  items: Array<{
    productId: string;
    productName: string;
    unit: UnitOfMeasure;
    quantityRequested?: number;
    quantityBought: number;
    pricePaid: number;
    supplierId: string;
    notes?: string;
  }>;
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
  /** Quantidade originalmente solicitada pela gerente, preservada durante a negociação. */
  requestedQuantity?: number;
  desiredQuantity?: number;
  lastPurchasedQuantity?: number;
  currentPrice?: number;
  supplierId?: string;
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
    desiredQuantity?: number;
    lastPurchasedQuantity?: number;
    notes?: string;
  }>;
}

export interface AppDatabase {
  /** Identifica a versão dos dados iniciais importados sem invalidar backups antigos. */
  dataVersion?: string;
  products: Product[];
  suppliers: Supplier[];
  categories: string[];
  pendingProductSuggestions: PendingProductSuggestion[];
  supplierProductLinks: SupplierProductLink[];
  quoteHistory: QuoteHistoryEntry[];
  purchaseOrders: PurchaseOrderRecord[];
}
