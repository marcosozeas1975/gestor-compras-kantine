export type UnitOfMeasure = 'UN' | 'CX' | 'KG' | 'PCT' | 'LT' | 'FD' | 'LATA' | 'MÇ';

export interface Supplier {
  id: string;
  name: string;
  phone?: string;
  contactName?: string;
}

export interface PurchaseHistoryEntry {
  id: string;
  date: string; // ISO string or YYYY-MM-DD
  weekLabel: string; // Ex: "Semana 38 / 2026"
  quantityBought?: number;
  pricePaid?: number; // Preço unitário pago
}

export interface Product {
  id: string;
  name: string;
  category: string; // Ex: Hortifrúti, Limpeza, Embalagens, etc.
  unit: UnitOfMeasure;
  defaultSupplierId?: string;
  notes?: string;
  history: PurchaseHistoryEntry[];
}

export interface WeeklyOrderSelectionItem {
  productId: string;
  productName: string;
  category: string;
  unit: UnitOfMeasure;
  selected: boolean;
  desiredQuantity?: number;
  lastPurchasedQuantity?: number;
  // Campos preenchidos pelo comprador após importação / cotação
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
  products: Product[];
  suppliers: Supplier[];
  categories: string[];
}
